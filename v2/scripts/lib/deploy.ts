// The V2 deployment: the stack (lib/stack.ts), then the chain's router allowlist and pairs, then the
// hand-over of every Ownable2Step contract to the owner Safe. scripts/deploy.ts is the command-line entry;
// the fork rehearsal (scripts/rehearse.ts) calls `runDeploy` in-process so that it trades against a
// deployment made by exactly this code, and reads the addresses back from the record it writes.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chainConfig, type ChainConfig } from "../chains.js";
import { NATIVE, pairConfig, type PairEntry } from "../pairs.js";
import { confirmTx, deployStack, requireCode, sameAddress, type DeployStep, type Stack } from "./stack.js";

/// The contracts that are Ownable2Step and must end up owned by the Safe. The token deployer has no
/// owner (its one setter is spent during the deploy), and the staking pool and creator vault
/// implementations are ownerless templates.
export const OWNED = ["hook", "escrow", "factory"] as const;

export type DeployEnv = {
  V2_OWNER_SAFE?: string;
  CONFIRM_MAINNET?: string;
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
  /// Whether a deployment record for this network already exists.
  recordExists: boolean;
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
    // ownership to it would hand V2 to one key.
    if (p.live) throw new Error(`V2_OWNER_SAFE ${safe} has no code on ${p.networkName}: it must be the deployed Safe`);
    warnings.push(`V2_OWNER_SAFE ${safe} has no code; accepted only because ${p.networkName} is a local simulation`);
  }

  // Verification compiles with the production profile, so a live deployment must be built with it too,
  // or the explorers could not match the bytecode (and the hook's mined address would differ from a
  // rehearsal made with the other profile).
  if (p.live && p.buildProfile !== "production") {
    throw new Error("a live deployment must be built with --build-profile production");
  }
  // The record of a live deployment is the only place its addresses and salts are written down; a
  // second run must not overwrite it.
  if (p.live && p.recordExists) {
    throw new Error(`scripts/deployed.${p.networkName}.json already exists; move it aside to deploy a new stack`);
  }
  return { cfg, safe, warnings };
}

/// Registers the configured pairs on the factory, each confirmed and read back.
export async function registerPairs(factory: any, pairs: PairEntry[], steps: DeployStep[], confirmations = 1) {
  for (const p of pairs) {
    const cfg = pairConfig(p);
    await confirmTx(await factory.setPair(p.address, cfg), `factory.setPair ${p.symbol}`, steps, confirmations);
    const got = await factory.pairConfig(p.address);
    if (!got.enabled || Number(got.decimals) !== p.decimals || Number(got.tickLower) !== p.tickLower || Number(got.tickUpper) !== p.tickUpper) {
      throw new Error(`pair ${p.symbol} does not read back`);
    }
  }
}

/// Makes the hook's router allowlist exactly the chain's configured routers: enables the missing ones and
/// disables the hook's constructor defaults where they are not configured (they are Robinhood Chain
/// addresses). On 4663 the defaults are exactly the configured routers, so nothing is sent.
export async function reconcileRouters(hook: any, routers: string[], steps: DeployStep[], confirmations = 1) {
  const defaults: string[] = [await hook.UNIVERSAL_ROUTER(), await hook.UNIVERSAL_ROUTER_2_1_2()];
  for (const r of defaults) {
    if (!routers.some((c) => sameAddress(c, r)) && (await hook.routerAllowed(r))) {
      await confirmTx(await hook.setRouter(r, false), `hook.setRouter ${r} false`, steps, confirmations);
    }
  }
  for (const r of routers) {
    if (!(await hook.routerAllowed(r))) {
      await confirmTx(await hook.setRouter(r, true), `hook.setRouter ${r} true`, steps, confirmations);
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

/// What the deployment writes to scripts/deployed.<network>.json, and what the rehearsal reads back.
export type DeploymentRecord = {
  status: "stack-deployed" | "configured" | "ownership-pending";
  network: string;
  chainId: number;
  buildProfile: string;
  deployer: string;
  ownerSafe: string;
  feeWallet: string;
  poolManager: string;
  v1Factory: string;
  universalRouters: string[];
  contracts: {
    IgnitionXHook: { address: string; salt: string; create2Deployer: string; constructorArgs: string[] };
    FeeEscrowV2: { address: string; constructorArgs: string[] };
    TokenDeployerV2: { address: string; constructorArgs: string[] };
    LaunchFactoryV2: { address: string; constructorArgs: string[] };
    StakingPoolV2: { address: string; constructorArgs: string[] };
    CreatorVaultV2: { address: string; constructorArgs: string[] };
  };
  pairs: { symbol: string; address: string; decimals: number; tickLower: number; tickUpper: number; assumedUsdPrice: number }[];
  steps: { step: string; tx: string; block: number; gasUsed: string; address?: string }[];
  totalGas: string;
  writtenAt: string;
};

function buildRecord(status: DeploymentRecord["status"], ctx: { networkName: string; cfg: ChainConfig; buildProfile: string; deployer: string; safe: string }, s: Stack, steps: DeployStep[]): DeploymentRecord {
  const { cfg } = ctx;
  return jsonify({
    status,
    network: ctx.networkName,
    chainId: cfg.chainId,
    buildProfile: ctx.buildProfile,
    deployer: ctx.deployer,
    ownerSafe: ctx.safe,
    feeWallet: cfg.feeWallet,
    poolManager: cfg.poolManager,
    v1Factory: cfg.v1Factory,
    universalRouters: cfg.universalRouters,
    contracts: {
      IgnitionXHook: { address: s.hookAddress, salt: s.hookSalt, create2Deployer: cfg.create2Deployer, constructorArgs: [cfg.poolManager, ctx.deployer] },
      FeeEscrowV2: { address: s.escrowAddress, constructorArgs: [cfg.poolManager, s.hookAddress, ctx.deployer, cfg.feeWallet] },
      TokenDeployerV2: { address: s.tokenDeployerAddress, constructorArgs: [] },
      LaunchFactoryV2: {
        address: s.factoryAddress,
        constructorArgs: [cfg.poolManager, s.hookAddress, s.escrowAddress, s.tokenDeployerAddress, cfg.v1Factory, ctx.deployer],
      },
      StakingPoolV2: { address: s.stakingPoolImplementation, constructorArgs: [s.factoryAddress, s.escrowAddress] },
      CreatorVaultV2: { address: s.creatorVaultImplementation, constructorArgs: [s.factoryAddress, s.escrowAddress] },
    },
    pairs: cfg.pairs.map((p) => ({ symbol: p.symbol, address: p.address, decimals: p.decimals, tickLower: p.tickLower, tickUpper: p.tickUpper, assumedUsdPrice: p.assumedUsdPrice })),
    steps,
    totalGas: steps.reduce((a, x) => a + x.gasUsed, 0n),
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

  const { cfg, safe, warnings } = preflight(
    { networkName: o.networkName, live, chainId, env: o.env, deployer: deployer.address, safeHasCode, buildProfile: o.buildProfile, recordExists: existsSync(file) },
    ethers.isAddress,
  );
  for (const w of warnings) log(`WARNING: ${w}`);
  const balance: bigint = await ethers.provider.getBalance(deployer.address);
  log(`Ignition X V2 deployment on ${cfg.name} (${cfg.chainId}), network "${o.networkName}"${live ? " (LIVE)" : " (local simulation)"}`);
  log(`  build profile ${o.buildProfile}; deployer ${deployer.address}, balance ${ethers.formatEther(balance)} ETH; owner Safe ${safe}`);
  if (balance === 0n) throw new Error("the deployer has no ETH for gas");
  for (const p of cfg.pairs) if (p.address !== NATIVE) await requireCode(ethers, p.address, `pair ${p.symbol}`);

  // 1. The stack, wired.
  const s = await deployStack(ethers, deployer, {
    poolManager: cfg.poolManager,
    v1Factory: cfg.v1Factory,
    feeWallet: cfg.feeWallet,
    create2Deployer: cfg.create2Deployer,
    confirmations,
    log,
  });
  const steps = s.steps;
  const ctx = { networkName: o.networkName, cfg, buildProfile: o.buildProfile, deployer: deployer.address, safe };
  // Written after every phase, so a failure part-way still leaves the addresses on disk.
  const write = (status: DeploymentRecord["status"]) => {
    const record = buildRecord(status, ctx, s, steps);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
    return record;
  };
  write("stack-deployed");

  // 2. Routers, pairs and the fee wallet (set by the escrow's constructor; checked, not sent).
  await reconcileRouters(s.hook, cfg.universalRouters, steps, confirmations);
  log(`  routers allowlisted: ${cfg.universalRouters.join(", ")}`);
  await registerPairs(s.factory, cfg.pairs, steps, confirmations);
  log(`  pairs registered: ${cfg.pairs.map((p) => `${p.symbol} [${p.tickLower}, ${p.tickUpper}]`).join(", ")}`);
  if (!sameAddress(await s.escrow.feeWallet(), cfg.feeWallet)) {
    await confirmTx(await s.escrow.setFeeWallet(cfg.feeWallet), "escrow.setFeeWallet", steps, confirmations);
  }
  if (!sameAddress(await s.escrow.feeWallet(), cfg.feeWallet)) throw new Error("fee wallet does not read back");
  log(`  fee wallet ${cfg.feeWallet}`);
  write("configured");

  // 3. Ownership: step one of Ownable2Step. The deployer stays owner until the Safe accepts, so nothing
  // is lost if the Safe address turns out to be wrong; the deployer can then transfer again.
  const owned: Record<(typeof OWNED)[number], any> = { hook: s.hook, escrow: s.escrow, factory: s.factory };
  for (const name of OWNED) {
    await confirmTx(await owned[name].transferOwnership(safe), `${name}.transferOwnership`, steps, confirmations);
    if (!sameAddress(await owned[name].pendingOwner(), safe)) throw new Error(`${name}.pendingOwner() is not the Safe`);
  }
  log(`  ownership pending to ${safe} on hook, escrow and factory (the Safe must call acceptOwnership on each)`);
  const record = write("ownership-pending");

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
