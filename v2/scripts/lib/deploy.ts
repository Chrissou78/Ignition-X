// The V2 deployment: the stack (lib/stack.ts), then the chain's router allowlist and pairs, then the
// hand-over of every Ownable2Step contract to the owner Safe. scripts/deploy.ts is the command-line entry;
// the fork rehearsal (scripts/rehearse.ts) calls `runDeploy` in-process so that it trades against a
// deployment made by exactly this code, and reads the addresses back from the record it writes.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHAINS, chainConfig, type ChainConfig } from "../chains.js";
import { NATIVE, pairConfig, type PairEntry } from "../pairs.js";
import {
  confirmTx,
  deployStack,
  requireCode,
  sameAddress,
  type DeployStep,
  type PendingTx,
  type StackAddresses,
} from "./stack.js";

/// The contracts that are Ownable2Step and must end up owned by the Safe. The token deployer has no
/// owner (its one setter is spent during the deploy), and the staking pool and creator vault
/// implementations are ownerless templates.
export const OWNED = ["hook", "escrow", "factory"] as const;

export type DeployEnv = {
  V2_OWNER_SAFE?: string;
  CONFIRM_MAINNET?: string;
  /// "yes" to accept a plain wallet as the owner on a live network (a chain safe.global does not support yet).
  V2_OWNER_IS_EOA?: string;
};

export type Preflight = {
  networkName: string;
  /// True for any network reached over HTTP, i.e. a real chain; false for an in-process simulation
  /// (the default network, or `rhfork`).
  live: boolean;
  chainId: bigint;
  env: DeployEnv;
  deployer: string;
  /// Whether V2_OWNER_SAFE has code, when it is a valid address (undefined otherwise).
  safeHasCode?: boolean;
  buildProfile: string;
  /// Whether a deployment record for this network name already exists.
  recordExists: boolean;
  /// Existing records (file names) of live deployments on the same chain id, whatever network name they
  /// were made under (see `liveRecordsForChain`).
  liveRecordsForChain: string[];
  /// Whether the configured fee wallet accepts a plain 1-wei ETH transfer from the deployer, simulated
  /// with eth_call (see `acceptsPlainEth`); undefined when it could not be asked (no deployer balance).
  feeWalletAcceptsEth?: boolean;
};

/// Every check that must pass before a single transaction is sent. Kept free of I/O so the refusals are
/// unit-tested offline (test/deploy.test.ts) without ever connecting to a real chain.
export function preflight(p: Preflight, isAddress: (a: string) => boolean): { cfg: ChainConfig; safe: string; warnings: string[] } {
  const warnings: string[] = [];
  // A live chain means real funds: the operator must say so explicitly, every time.
  if (p.live && p.env.CONFIRM_MAINNET !== "yes") {
    throw new Error(`refusing to deploy to the live network "${p.networkName}" without CONFIRM_MAINNET=yes`);
  }
  const cfg = chainConfig(p.chainId);

  const safe = (p.env.V2_OWNER_SAFE ?? "").trim();
  if (safe === "") throw new Error("V2_OWNER_SAFE is not set: the address of the Safe that will own V2");
  if (!isAddress(safe) || BigInt(safe) === 0n) throw new Error(`V2_OWNER_SAFE is not a valid address: ${safe}`);
  if (sameAddress(safe, p.deployer)) throw new Error("V2_OWNER_SAFE is the deployer itself; it must be the Safe");
  if (p.safeHasCode === false) {
    // A Safe is a contract. An EOA here would most likely be a pasted signer address, and transferring
    // ownership to it would hand V2 to one key. On a chain safe.global does not support yet (Elysium) the owner
    // is deliberately a plain wallet until it does, so that is allowed only when asked for by name.
    if (p.live && p.env.V2_OWNER_IS_EOA === "yes") {
      warnings.push(`V2_OWNER_SAFE ${safe} is a plain wallet (V2_OWNER_IS_EOA=yes): one key owns V2 on ${p.networkName} until ownership moves to a Safe`);
    } else if (p.live) {
      throw new Error(`V2_OWNER_SAFE ${safe} has no code on ${p.networkName}: it must be the deployed Safe (or set V2_OWNER_IS_EOA=yes for a plain wallet on purpose)`);
    } else {
      warnings.push(`V2_OWNER_SAFE ${safe} has no code; accepted only because ${p.networkName} is a local simulation`);
    }
  }

  // Verification compiles with the production profile, so a live deployment must be built with it too,
  // or the explorers could not match the bytecode (and the hook's mined address would differ from a
  // rehearsal made with the other profile).
  if (p.live && p.buildProfile !== "production") {
    throw new Error("a live deployment must be built with --build-profile production");
  }
  // The record of a live deployment is the only place its addresses and salts are written down; a
  // second run must not overwrite it, and a second deployment to the same chain under another network
  // name (an alias in hardhat.config.js) is almost certainly a mistake too.
  if (p.live && p.recordExists) {
    throw new Error(`scripts/deployed.${p.networkName}.json already exists; move it aside to deploy a new stack`);
  }
  if (p.live && p.liveRecordsForChain.length > 0) {
    throw new Error(
      `a live deployment to chain ${p.chainId} is already recorded in ${p.liveRecordsForChain.join(", ")}; move it aside to deploy a new stack`,
    );
  }
  // Every launch pays its creation fee to the fee wallet in ETH, in the launch transaction, and a launch
  // whose fee cannot be paid reverts; with nothing staked, a native-pair launch's stakers' share is also
  // forwarded to it in ETH. A fee wallet that refuses ETH would therefore stop every launch, so a live
  // deployment refuses it outright. It should be a Safe, which accepts ETH.
  if (BigInt(cfg.feeWallet) === 0n) {
    // A placeholder left in scripts/chains.ts: a 1-wei transfer to the zero address "succeeds", so the check
    // below would not catch it, and every creation fee would be burned.
    throw new Error(`the fee wallet for chain ${p.chainId} is the zero address: set the chain's fee-wallet Safe in scripts/chains.ts`);
  }
  if (p.feeWalletAcceptsEth === false) {
    const msg = `the fee wallet ${cfg.feeWallet} does not accept a plain ETH transfer (an eth_call of 1 wei from the deployer reverted); it must be a Safe or another account that accepts ETH`;
    if (p.live) throw new Error(msg);
    warnings.push(`${msg}; accepted only because ${p.networkName} is a local simulation`);
  }
  return { cfg, safe, warnings };
}

/// Whether `to` accepts a plain ETH transfer of 1 wei from `from`, simulated with eth_call (nothing is
/// sent). 1 wei rather than 0, because a contract with a non-payable fallback accepts an empty call but
/// refuses any value. `from` must hold at least 1 wei for the simulation to mean anything.
export async function acceptsPlainEth(ethers: any, from: string, to: string): Promise<boolean> {
  try {
    await ethers.provider.call({ from, to, value: 1n, data: "0x" });
    return true;
  } catch {
    return false;
  }
}

/// Called with every transaction as soon as it is sent, before its receipt is awaited.
export type OnSent = (pending: PendingTx) => void | Promise<void>;

/// Sends one transaction, reports it, and waits for its confirmation.
async function send(txPromise: Promise<any>, step: string, steps: DeployStep[], confirmations: number, onSent?: OnSent) {
  const tx = await txPromise;
  await onSent?.({ step, tx: tx.hash });
  return confirmTx(tx, step, steps, confirmations);
}

/// Whether the factory's stored PairConfig is exactly the one `pairConfig(p)` registers.
export function pairMatches(got: any, p: PairEntry): boolean {
  const want = pairConfig(p);
  return got.enabled === true && Number(got.decimals) === want.decimals && Number(got.tickSpacing) === want.tickSpacing
    && sameAddress(got.oraclePool, want.oraclePool) && BigInt(got.minOracleLiquidity) === want.minOracleLiquidity;
}

/// Registers the configured pairs on the factory, each confirmed and read back.
export async function registerPairs(factory: any, pairs: PairEntry[], steps: DeployStep[], confirmations = 1, onSent?: OnSent) {
  for (const p of pairs) {
    await send(factory.setPair(p.address, pairConfig(p)), `factory.setPair ${p.symbol}`, steps, confirmations, onSent);
    if (!pairMatches(await factory.pairConfig(p.address), p)) throw new Error(`pair ${p.symbol} does not read back`);
  }
}

/// A one-line description of a pair's pricing, for logs.
export function describePair(p: PairEntry): string {
  return p.address === NATIVE ? `${p.symbol} (ETH range)` : `${p.symbol} (oracle ${p.oraclePool}, min liquidity ${p.minOracleLiquidity})`;
}

/// Makes the hook's router allowlist exactly the chain's configured routers: enables the missing ones and
/// disables the hook's constructor defaults where they are not configured (they are Robinhood Chain
/// addresses). On 4663 the defaults are exactly the configured routers, so nothing is sent.
export async function reconcileRouters(hook: any, routers: string[], steps: DeployStep[], confirmations = 1, onSent?: OnSent) {
  const defaults: string[] = [await hook.UNIVERSAL_ROUTER(), await hook.UNIVERSAL_ROUTER_2_1_2()];
  for (const r of defaults) {
    if (!routers.some((c) => sameAddress(c, r)) && (await hook.routerAllowed(r))) {
      await send(hook.setRouter(r, false), `hook.setRouter ${r} false`, steps, confirmations, onSent);
    }
  }
  for (const r of routers) {
    if (!(await hook.routerAllowed(r))) {
      await send(hook.setRouter(r, true), `hook.setRouter ${r} true`, steps, confirmations, onSent);
    }
  }
  for (const r of [...defaults, ...routers]) {
    const want = routers.some((c) => sameAddress(c, r));
    if ((await hook.routerAllowed(r)) !== want) throw new Error(`router ${r} allowlist does not read back`);
  }
}

function jsonify(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

export function recordPath(root: string, networkName: string): string {
  return path.join(root, "scripts", `deployed.${networkName}.json`);
}

/// The records under scripts/ of live deployments to `chainId`, by file name. A record that cannot be
/// read, or predates the `live` field, counts as live: the guard it feeds must fail safe.
export function liveRecordsForChain(root: string, chainId: number | bigint): string[] {
  const dir = path.join(root, "scripts");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^deployed\..+\.json$/.test(f))
    .filter((f) => {
      try {
        const r = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
        return BigInt(r.chainId) === BigInt(chainId) && r.live !== false;
      } catch {
        return true;
      }
    });
}

/// How far a deployment got:
/// - `partial:<step>`: the stack (hook, escrow, token deployer, factory, wiring) stopped after `<step>`;
/// - `stack-deployed`: the stack is deployed and wired; routers, pairs or the fee wallet are not done;
/// - `configured`: everything but the ownership transfers, of which `steps` lists the ones confirmed;
/// - `ownership-pending`: done; the Safe must accept ownership.
export type DeploymentStatus = `partial:${string}` | "stack-deployed" | "configured" | "ownership-pending";

type Contracts = {
  IgnitionXHook: { address: string; salt: string; create2Deployer: string; constructorArgs: string[] };
  FeeEscrowV2: { address: string; constructorArgs: string[] };
  TokenDeployerV2: { address: string; constructorArgs: string[] };
  LaunchFactoryV2: { address: string; constructorArgs: string[] };
  StakingPoolV2: { address: string; constructorArgs: string[] };
  CreatorVaultV2: { address: string; constructorArgs: string[] };
};

/// What the deployment writes to scripts/deployed.<network>.json, and what the rehearsal reads back.
/// `contracts` lists only confirmed contracts, so in a `partial:` record some are missing.
export type DeploymentRecord = {
  status: DeploymentStatus;
  network: string;
  /// Whether the network was a real chain (reached over HTTP) rather than a local simulation.
  live: boolean;
  chainId: number;
  buildProfile: string;
  deployer: string;
  ownerSafe: string;
  feeWallet: string;
  poolManager: string;
  weth: string;
  v3Factory: string;
  v1Factory: string;
  /// The factory's native settings (wei as a decimal string, and a tick). Absent from records written before they
  /// became per-chain, which used Robinhood Chain's 0.0005 ETH and 46000.
  creationFee?: string;
  nativeTickLower?: number;
  universalRouters: string[];
  contracts: Contracts;
  /// A transaction that was sent but not confirmed when the record was written. In a record left by a
  /// deployment that stopped, look its hash up on the explorer: it may well have succeeded.
  pendingTx?: PendingTx;
  /// `minOracleLiquidity` is a decimal string (a uint128 does not fit a JSON number).
  pairs: { symbol: string; address: string; decimals: number; oraclePool: string; minOracleLiquidity: string }[];
  steps: { step: string; tx: string; block: number; gasUsed: string; address?: string }[];
  totalGas: string;
  writtenAt: string;
};

type RecordContext = { networkName: string; live: boolean; cfg: ChainConfig; buildProfile: string; deployer: string; safe: string };

function buildRecord(status: DeploymentStatus, ctx: RecordContext, a: StackAddresses, steps: DeployStep[], pendingTx?: PendingTx): DeploymentRecord {
  const { cfg } = ctx;
  const contracts: Partial<Contracts> = {};
  if (a.hook) {
    contracts.IgnitionXHook = { address: a.hook, salt: a.hookSalt!, create2Deployer: cfg.create2Deployer, constructorArgs: [cfg.poolManager, ctx.deployer] };
  }
  if (a.escrow) contracts.FeeEscrowV2 = { address: a.escrow, constructorArgs: [cfg.poolManager, a.hook!, ctx.deployer, cfg.feeWallet] };
  if (a.tokenDeployer) contracts.TokenDeployerV2 = { address: a.tokenDeployer, constructorArgs: [] };
  if (a.factory) {
    contracts.LaunchFactoryV2 = {
      address: a.factory,
      constructorArgs: [
        cfg.poolManager, a.hook!, a.escrow!, a.tokenDeployer!, cfg.weth, cfg.v3Factory, cfg.v1Factory, ctx.deployer,
        cfg.creationFee.toString(), cfg.nativeTickLower,
      ],
    };
    contracts.StakingPoolV2 = { address: a.stakingPoolImplementation!, constructorArgs: [a.factory, a.escrow!] };
    contracts.CreatorVaultV2 = { address: a.creatorVaultImplementation!, constructorArgs: [a.factory, a.escrow!] };
  }
  return jsonify({
    status,
    network: ctx.networkName,
    live: ctx.live,
    chainId: cfg.chainId,
    buildProfile: ctx.buildProfile,
    deployer: ctx.deployer,
    ownerSafe: ctx.safe,
    feeWallet: cfg.feeWallet,
    poolManager: cfg.poolManager,
    weth: cfg.weth,
    v3Factory: cfg.v3Factory,
    v1Factory: cfg.v1Factory,
    creationFee: cfg.creationFee.toString(),
    nativeTickLower: cfg.nativeTickLower,
    universalRouters: cfg.universalRouters,
    contracts,
    pendingTx,
    pairs: cfg.pairs.map((p) => ({ symbol: p.symbol, address: p.address, decimals: p.decimals, oraclePool: p.oraclePool, minOracleLiquidity: p.minOracleLiquidity })),
    steps,
    totalGas: steps.reduce((x, st) => x + st.gasUsed, 0n),
    writtenAt: new Date().toISOString(),
  }) as DeploymentRecord;
}

/// The hardhat-verify commands for a deployment record, one per contract.
export function verifyCommands(r: DeploymentRecord): string[] {
  return Object.entries(r.contracts).map(
    ([name, c]) => `npx hardhat verify blockscout --network ${r.network} --contract contracts/${name}.sol:${name} ${c.address} ${c.constructorArgs.join(" ")}`.trimEnd(),
  );
}

/// Runs the whole deployment on the connected network and returns the record it wrote.
export async function runDeploy(
  conn: any,
  o: {
    networkName: string;
    buildProfile: string;
    root: string;
    env: DeployEnv;
    log?: (line: string) => void;
    confirmations?: number;
    /// The signer to deploy from; the network's first account when omitted. The rehearsal passes the
    /// real deployer's address, impersonated on the fork, to predict the mainnet addresses exactly.
    deployer?: any;
  },
) {
  const { ethers } = conn;
  const log = o.log ?? console.log;
  const confirmations = o.confirmations ?? 1;
  const live = conn.networkConfig.type === "http";
  const chainId: bigint = (await ethers.provider.getNetwork()).chainId;
  const deployer = o.deployer ?? (await ethers.getSigners())[0];
  const file = recordPath(o.root, o.networkName);
  const safeCandidate = (o.env.V2_OWNER_SAFE ?? "").trim();
  const safeHasCode = ethers.isAddress(safeCandidate) ? (await ethers.provider.getCode(safeCandidate)) !== "0x" : undefined;
  // Asked only of a chain with a config (preflight refuses the others) and a funded deployer (the
  // simulation needs its 1 wei; an unfunded deployer is refused just after preflight anyway).
  const configured = CHAINS[Number(chainId)];
  const balance: bigint = await ethers.provider.getBalance(deployer.address);
  const feeWalletAcceptsEth = configured !== undefined && balance > 0n
    ? await acceptsPlainEth(ethers, deployer.address, configured.feeWallet)
    : undefined;

  const { cfg, safe, warnings } = preflight(
    {
      networkName: o.networkName,
      live,
      chainId,
      env: o.env,
      deployer: deployer.address,
      safeHasCode,
      buildProfile: o.buildProfile,
      recordExists: existsSync(file),
      liveRecordsForChain: liveRecordsForChain(o.root, chainId),
      feeWalletAcceptsEth,
    },
    ethers.isAddress,
  );
  for (const w of warnings) log(`WARNING: ${w}`);
  log(`Ignition X V2 deployment on ${cfg.name} (${cfg.chainId}), network "${o.networkName}"${live ? " (LIVE)" : " (local simulation)"}`);
  log(`  build profile ${o.buildProfile}; deployer ${deployer.address}, balance ${ethers.formatEther(balance)} ETH; owner Safe ${safe}`);
  if (balance === 0n) throw new Error("the deployer has no ETH for gas");
  await requireCode(ethers, cfg.weth, "WETH");
  await requireCode(ethers, cfg.v3Factory, "Uniswap V3 factory");
  for (const p of cfg.pairs) {
    if (p.address === NATIVE) continue;
    await requireCode(ethers, p.address, `pair ${p.symbol}`);
    await requireCode(ethers, p.oraclePool, `reference pool of ${p.symbol}`);
  }

  // The record is rewritten before and after every transaction, so a deployment that stops for any
  // reason (a revert, an RPC error, a closed terminal) leaves on disk every confirmed address and the
  // hash of the transaction it was waiting for. README-deploy.md says what to do with each status.
  const ctx: RecordContext = { networkName: o.networkName, live, cfg, buildProfile: o.buildProfile, deployer: deployer.address, safe };
  let addresses: StackAddresses = {};
  let steps: DeployStep[] = [];
  let status: DeploymentStatus = "partial:started";
  // Written to a temporary file and renamed over the record, so the record on disk is always one whole
  // version: a process killed mid-write leaves the previous version (and a stray .tmp), never a
  // truncated file.
  const write = (pendingTx?: PendingTx) => {
    const record = buildRecord(status, ctx, addresses, steps, pendingTx);
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
    renameSync(tmp, file);
    return record;
  };
  const onSent: OnSent = (pending) => {
    write(pending);
  };

  // 1. The stack, wired.
  const s = await deployStack(ethers, deployer, {
    poolManager: cfg.poolManager,
    v1Factory: cfg.v1Factory,
    weth: cfg.weth,
    v3Factory: cfg.v3Factory,
    feeWallet: cfg.feeWallet,
    creationFee: cfg.creationFee,
    nativeTickLower: cfg.nativeTickLower,
    create2Deployer: cfg.create2Deployer,
    confirmations,
    log,
    onProgress: (p) => {
      addresses = p.addresses;
      steps = p.steps;
      status = `partial:${p.lastStep}`;
      write(p.pending);
    },
  });
  steps = s.steps;
  status = "stack-deployed";
  write();

  // 2. Routers, pairs and the fee wallet (set by the escrow's constructor; checked, not sent).
  await reconcileRouters(s.hook, cfg.universalRouters, steps, confirmations, onSent);
  log(`  routers allowlisted: ${cfg.universalRouters.join(", ")}`);
  await registerPairs(s.factory, cfg.pairs, steps, confirmations, onSent);
  log(`  pairs registered: ${cfg.pairs.map(describePair).join(", ")}`);
  if (!sameAddress(await s.escrow.feeWallet(), cfg.feeWallet)) {
    await send(s.escrow.setFeeWallet(cfg.feeWallet), "escrow.setFeeWallet", steps, confirmations, onSent);
  }
  if (!sameAddress(await s.escrow.feeWallet(), cfg.feeWallet)) throw new Error("fee wallet does not read back");
  log(`  fee wallet ${cfg.feeWallet}`);
  status = "configured";
  write();

  // 3. Ownership: step one of Ownable2Step. The deployer stays owner until the Safe accepts, so nothing
  // is lost if the Safe address turns out to be wrong; the deployer can then transfer again.
  const owned: Record<(typeof OWNED)[number], any> = { hook: s.hook, escrow: s.escrow, factory: s.factory };
  for (const name of OWNED) {
    await send(owned[name].transferOwnership(safe), `${name}.transferOwnership`, steps, confirmations, onSent);
    if (!sameAddress(await owned[name].pendingOwner(), safe)) throw new Error(`${name}.pendingOwner() is not the Safe`);
    write();
  }
  log(`  ownership pending to ${safe} on hook, escrow and factory (the Safe must call acceptOwnership on each)`);
  status = "ownership-pending";
  const record = write();

  log("");
  log("Deployed:");
  for (const [name, c] of Object.entries(record.contracts)) log(`  ${name.padEnd(16)} ${c.address}`);
  log("");
  log("Gas per step:");
  for (const st of record.steps) log(`  ${st.step.padEnd(52)} ${st.gasUsed.padStart(10)}`);
  log(`  ${"total".padEnd(52)} ${record.totalGas.padStart(10)}`);
  log("");
  log(`Record written to ${path.relative(o.root, file)}`);
  if (live) {
    log("");
    log("Verify (from v2/):");
    for (const c of verifyCommands(record)) log("  " + c);
  }
  return { record, stack: s, file };
}
