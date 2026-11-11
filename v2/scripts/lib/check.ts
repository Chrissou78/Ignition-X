// Read-only checks of a V2 deployment against its record and the chain config: what the operator verifies
// after the deploy and again after the Safe accepts ownership (scripts/check.ts), and what the fork
// rehearsal asserts. Nothing here sends a transaction.

import type { ChainConfig } from "../chains.js";
import { ALL_HOOK_MASK, HOOK_FLAGS } from "../mineHook.js";
import type { DeploymentRecord } from "./deploy.js";
import { OWNED, describePair, pairMatches } from "./deploy.js";
import { sameAddress } from "./stack.js";

/// EIP-170: the largest runtime code a contract may have.
export const MAX_CODE_SIZE = 24_576;

export type Ownership = "pending" | "accepted";
export type CheckResult = { check: string; ok: boolean; detail: string };

/// Runs every check and returns them all, failed ones included, so the operator sees the whole picture.
/// `expect` fixes the ownership state to require; left out, the state is read from the chain and the
/// check only requires the three contracts to agree on one of the two valid states.
export async function checkDeployment(ethers: any, record: DeploymentRecord, cfg: ChainConfig, expect?: Ownership) {
  const results: CheckResult[] = [];
  const add = (check: string, ok: boolean, detail = "") => results.push({ check, ok, detail });
  const c = record.contracts;

  let allHaveCode = true;
  for (const [name, x] of Object.entries(c)) {
    const bytes = (await ethers.provider.getCode(x.address)).length / 2 - 1;
    add(`${name} code size`, bytes > 0 && bytes < MAX_CODE_SIZE, `${bytes} bytes at ${x.address}`);
    if (bytes === 0) allHaveCode = false;
  }
  // Calling a getter on an address without code fails to decode; stop at the size checks instead, which
  // already say what is missing (typically the wrong network, or a record from another deployment).
  if (!allHaveCode) return { results, ok: false, ownership: undefined };

  // The hook: its flags, and that its address is the CREATE2 address of this repository's build of
  // IgnitionXHook with the recorded salt and arguments, which proves the deployed code is this build.
  add("hook address carries flags 0x2ACC", (BigInt(c.IgnitionXHook.address) & ALL_HOOK_MASK) === HOOK_FLAGS, c.IgnitionXHook.address);
  const initCode: string = (await (await ethers.getContractFactory("IgnitionXHook")).getDeployTransaction(...c.IgnitionXHook.constructorArgs)).data;
  const predicted: string = ethers.getCreate2Address(c.IgnitionXHook.create2Deployer, c.IgnitionXHook.salt, ethers.keccak256(initCode));
  add(
    "hook address = CREATE2(salt, this build)",
    sameAddress(predicted, c.IgnitionXHook.address),
    sameAddress(predicted, c.IgnitionXHook.address) ? "" : `predicted ${predicted}: build with the profile the deploy used (${record.buildProfile})`,
  );

  const hook = await ethers.getContractAt("IgnitionXHook", c.IgnitionXHook.address);
  const escrow = await ethers.getContractAt("FeeEscrowV2", c.FeeEscrowV2.address);
  const factory = await ethers.getContractAt("LaunchFactoryV2", c.LaunchFactoryV2.address);
  const tokenDeployer = await ethers.getContractAt("TokenDeployerV2", c.TokenDeployerV2.address);
  const is = async (check: string, got: Promise<string>, want: string) => {
    const g = await got;
    add(check, sameAddress(g, want), `${g}`);
  };

  // Wiring.
  await is("hook.poolManager()", hook.poolManager(), cfg.poolManager);
  await is("hook.factory()", hook.factory(), c.LaunchFactoryV2.address);
  await is("hook.escrow()", hook.escrow(), c.FeeEscrowV2.address);
  await is("escrow.hook()", escrow.hook(), c.IgnitionXHook.address);
  await is("tokenDeployer.factory()", tokenDeployer.factory(), c.LaunchFactoryV2.address);
  await is("factory.hook()", factory.hook(), c.IgnitionXHook.address);
  await is("factory.escrow()", factory.escrow(), c.FeeEscrowV2.address);
  await is("factory.tokenDeployer()", factory.tokenDeployer(), c.TokenDeployerV2.address);
  await is("factory.v1Factory()", factory.v1Factory(), cfg.v1Factory);
  await is("factory.v3Factory()", factory.v3Factory(), cfg.v3Factory);
  await is("factory.stakingPoolImplementation()", factory.stakingPoolImplementation(), c.StakingPoolV2.address);
  await is("factory.creatorVaultImplementation()", factory.creatorVaultImplementation(), c.CreatorVaultV2.address);
  await is("escrow.feeWallet()", escrow.feeWallet(), cfg.feeWallet);
  const fee: bigint = await factory.creationFee();
  add(`factory.creationFee() = ${cfg.creationFee}`, fee === cfg.creationFee, `${fee}`);
  const lower = Number(await factory.ETH_TICK_LOWER());
  add(`factory.ETH_TICK_LOWER() = ${cfg.nativeTickLower}`, lower === cfg.nativeTickLower, `${lower}`);

  // Routers: exactly the configured ones, and the hook's built-in defaults only if configured.
  const defaults: string[] = [await hook.UNIVERSAL_ROUTER(), await hook.UNIVERSAL_ROUTER_2_1_2()];
  for (const r of [...new Set([...cfg.universalRouters, ...defaults])]) {
    const want = cfg.universalRouters.some((x) => sameAddress(x, r));
    const got: boolean = await hook.routerAllowed(r);
    add(`hook.routerAllowed(${r}) = ${want}`, got === want, `${got}`);
  }

  // Pairs: each stored exactly as configured, and each priceable now. A pair whose reference pool
  // cannot price a launch at this moment (too little history or liquidity) is reported as a failure:
  // launches on it would be refused until the owner points it at another pool (README-deploy.md).
  await is("factory.weth()", factory.weth(), cfg.weth);
  for (const p of cfg.pairs) {
    const got = await factory.pairConfig(p.address);
    add(
      `pair ${describePair(p)}`,
      pairMatches(got, p),
      `enabled ${got.enabled}, ${got.decimals} dec, spacing ${got.tickSpacing}, oracle ${got.oraclePool}, min ${got.minOracleLiquidity}`,
    );
    try {
      const [lower, upper, mean] = await factory.previewRange(p.address);
      add(`pair ${p.symbol} priced now`, true, `range [${lower}, ${upper}] for the token as currency1, mean tick ${mean}`);
    } catch (e: any) {
      add(`pair ${p.symbol} priced now`, false, revertName(factory, e));
    }
  }

  // Ownership: all three pending to the Safe (deployer still owner), or all three accepted by it.
  const owned: Record<(typeof OWNED)[number], any> = { hook, escrow, factory };
  const states: Ownership[] = [];
  for (const name of OWNED) {
    const owner: string = await owned[name].owner();
    const pending: string = await owned[name].pendingOwner();
    const state: Ownership | undefined =
      sameAddress(owner, record.deployer) && sameAddress(pending, record.ownerSafe) ? "pending"
        : sameAddress(owner, record.ownerSafe) && BigInt(pending) === 0n ? "accepted"
          : undefined;
    if (state !== undefined) states.push(state);
    const ok = state !== undefined && (expect === undefined || state === expect);
    add(`${name} ownership ${expect ?? "pending or accepted"}`, ok, `owner ${owner}, pendingOwner ${pending}`);
  }
  const consistent = states.length === OWNED.length && states.every((s) => s === states[0]);
  add("ownership state is the same on all three", consistent, states.join(", "));

  return { results, ok: results.every((r) => r.ok), ownership: consistent ? states[0] : undefined };
}

/// The factory's custom error behind a failed call, by name (OracleUnavailable, OracleTooThin, ...),
/// whichever provider raised it; the provider's message when it is not one of the factory's errors.
function revertName(factory: any, e: any): string {
  for (const data of [e?.data, e?.error?.data, e?.info?.error?.data]) {
    if (typeof data !== "string" || data.length < 10) continue;
    try {
      const parsed = factory.interface.parseError(data);
      if (parsed) return parsed.name;
    } catch {
      // Not one of the factory's errors; try the next place a provider may have put the data.
    }
  }
  return e?.revert?.name ?? e?.shortMessage ?? String(e?.message ?? e);
}

export function printResults(results: CheckResult[], log: (l: string) => void = console.log) {
  for (const r of results) log(`  ${r.ok ? "ok  " : "FAIL"}  ${r.check}${r.detail ? `  (${r.detail})` : ""}`);
}
