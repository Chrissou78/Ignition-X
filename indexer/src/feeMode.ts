// Where a launch's LP fees go right now, read from the chain.
//
// FeeLocker holds each launch's locked position and pays its fees to one
// reward target. LaunchFactory records which contract is the launch's staking
// pool and which is its creator vault; comparing the live target with those
// two says the mode. An address that is neither is reported as null rather
// than guessed — a wrong "Stakers" pill would be a claim about someone's money.
//
// Launches made through a superseded factory are recorded only in THAT
// factory's mappings (the current factory falls back to its predecessor for
// stakingPoolOf but not for creatorFeeVaultOf), so every lookup here walks the
// chain of factories through previousFactory().
import { ContractFunctionRevertedError, ContractFunctionZeroDataError, getAddress, type PublicClient } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000";
// A launch's factory is at most a few generations back; the cap also keeps a
// misconfigured cycle from walking forever.
const MAX_FACTORY_HOPS = 5;

export type FeeMode = "stakers" | "creator";

export function feeModeFor(target: string, stakingPool: string, vault: string): FeeMode | null {
  const t = target.toLowerCase();
  if (t === ZERO) return null;
  if (stakingPool.toLowerCase() !== ZERO && t === stakingPool.toLowerCase()) return "stakers";
  if (vault.toLowerCase() !== ZERO && t === vault.toLowerCase()) return "creator";
  return null;
}

// First real address in the list, or the zero address. Pure so the
// "newest factory wins, zero means unset" rule can be tested without a chain.
export function firstNonZero(addresses: readonly string[]): string {
  return addresses.find((a) => a.toLowerCase() !== ZERO) ?? ZERO;
}

// True only when the contract itself answered that it has no such function, as
// older deployments do: an empty return, or an "execution reverted" carrying
// no revert data (RPC code 3, or code -32000 as some providers, Alchemy among
// them, report it). Anything else is treated as transient. In particular viem
// also maps any -32603 internal error that has a message to a
// ContractFunctionRevertedError, and some RPCs answer a timeout that way, so a
// revert error alone proves nothing. Swallowing a transient failure would
// quietly shorten a lookup and turn a real answer into null.
const hasRevertData = (data: unknown): boolean => {
  if (typeof data === "string") return data !== "" && data !== "0x";
  if (data && typeof data === "object") return hasRevertData((data as { data?: unknown }).data);
  return false;
};

export function isMissingFunctionError(err: unknown): boolean {
  const walk = (err as { walk?: (fn: (e: unknown) => boolean) => unknown } | null)?.walk;
  if (typeof walk !== "function") return false;
  if (walk.call(err, (e: unknown) => e instanceof ContractFunctionZeroDataError)) return true;

  const reverted = walk.call(err, (e: unknown) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | undefined;
  if (reverted) {
    // A revert with data is a function that exists and chose to revert.
    if (reverted.raw && reverted.raw !== "0x") return false;
    const rpc = reverted.walk((e) => typeof (e as { code?: unknown }).code === "number") as { code?: number } | null;
    return rpc?.code === 3;
  }

  // viem only turns a -32000 into a revert error when it carries data, so a
  // bare "execution reverted" -32000 arrives as the raw RPC error. Missing only
  // if nothing in the chain carries revert data.
  const isBareRevert = (e: unknown) => {
    const x = e as { code?: unknown; details?: unknown; message?: unknown; shortMessage?: unknown };
    if (x.code !== -32000) return false;
    return [x.details, x.shortMessage, x.message].some((m) => typeof m === "string" && m.toLowerCase().includes("execution reverted"));
  };
  if (!walk.call(err, isBareRevert)) return false;
  return !walk.call(err, (e: unknown) => hasRevertData((e as { data?: unknown }).data));
}

// Output order mirrors FeeLocker.sol's Position struct exactly; the tuple is
// positional, so a reordered or missing field would silently shift every read.
const feeLockerPositionsAbi = [
  {
    type: "function", name: "positions", stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
      { name: "tokenId", type: "uint256" }, { name: "projectToken", type: "address" }, { name: "weth", type: "address" },
      { name: "stakingPool", type: "address" }, { name: "exists", type: "bool" },
      { name: "totalTokenBurned", type: "uint256" }, { name: "burnCount", type: "uint256" },
      { name: "totalTokenClaimedToStaking", type: "uint256" }, { name: "totalWethClaimedToStaking", type: "uint256" },
      { name: "totalWethClaimedToPlatform", type: "uint256" }, { name: "claimCount", type: "uint256" },
    ],
  },
] as const;

const factoryAbi = [
  { type: "function", name: "stakingPoolOf", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "creatorFeeVaultOf", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "previousFactory", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

// StakingPool and CreatorFeeVault both record which locker and position feed them.
const rewardTargetAbi = [
  { type: "function", name: "feeLocker", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "feeLockerPositionId", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

// The current factory followed by each superseded one. The current factory's
// reads are never swallowed; an older one that predates previousFactory() just
// ends the walk.
export async function factoryChain(client: PublicClient, factory: `0x${string}`): Promise<`0x${string}`[]> {
  const chain: `0x${string}`[] = [factory];
  for (;;) {
    const current = chain[chain.length - 1];
    let prev: string;
    try {
      prev = await client.readContract({ address: current, abi: factoryAbi, functionName: "previousFactory" });
    } catch (err) {
      // A factory that predates previousFactory() simply has no predecessor
      // to follow — including the configured one (testnet's still does). Only
      // a genuinely missing getter ends the walk; anything else may be a
      // passing RPC failure and must not shorten the chain silently.
      if (isMissingFunctionError(err)) break;
      throw err;
    }
    if (prev.toLowerCase() === ZERO) break;
    const next = getAddress(prev) as `0x${string}`;
    if (chain.some((c) => c.toLowerCase() === next.toLowerCase())) break;
    chain.push(next);
    if (chain.length >= MAX_FACTORY_HOPS) {
      console.warn(`factory chain capped at ${MAX_FACTORY_HOPS}; ${next} has a further previousFactory() that is not followed`);
      break;
    }
  }
  return chain;
}

// The token's staking pool and creator vault, from the newest factory that
// knows of each.
export async function rewardTargetsOf(
  client: PublicClient,
  chain: readonly `0x${string}`[],
  token: `0x${string}`
): Promise<{ pool: string; vault: string }> {
  const read = async (functionName: "stakingPoolOf" | "creatorFeeVaultOf") => {
    const found: string[] = [];
    for (let i = 0; i < chain.length; i++) {
      try {
        found.push(await client.readContract({ address: chain[i], abi: factoryAbi, functionName, args: [token] }));
      } catch (err) {
        // A factory from before creator mode has no creatorFeeVaultOf — and
        // that can be the configured one (testnet's is). A genuinely missing
        // getter means "none here"; any other error may be transient and is
        // rethrown rather than read as "no vault".
        if (isMissingFunctionError(err)) continue;
        throw err;
      }
      // Newer factories win, so stop at the first hit.
      if (firstNonZero(found) !== ZERO) break;
    }
    return firstNonZero(found);
  };
  const [pool, vault] = await Promise.all([read("stakingPoolOf"), read("creatorFeeVaultOf")]);
  return { pool, vault };
}

export async function resolveFeeMode(
  client: PublicClient,
  factory: `0x${string}`,
  feeLocker: `0x${string}`,
  positionId: bigint,
  chain?: readonly `0x${string}`[]
): Promise<{ token: `0x${string}`; mode: FeeMode | null; target: string }> {
  const pos = await client.readContract({ address: feeLocker, abi: feeLockerPositionsAbi, functionName: "positions", args: [positionId] });
  const token = getAddress(pos[1]) as `0x${string}`;
  const target = pos[3];
  const { pool, vault } = await rewardTargetsOf(client, chain ?? (await factoryChain(client, factory)), token);
  return { token, mode: feeModeFor(target, pool, vault), target };
}

export type TokenFeeMode =
  | { status: "resolved"; mode: FeeMode; via: "locker" | "pre-creator-mode inference"; target: string }
  | { status: "mismatch"; detail: string }
  | { status: "unresolved"; detail: string };

// Resolves by TOKEN rather than by a stored position id. Position ids are only
// meaningful against the FeeLocker that issued them, and a launch can predate
// the current locker, so the reward target itself is asked which locker and
// position feed it, and that locker is then asked who it pays. `knownPool` is
// the pool the indexer recorded at PositionLocked time, if any.
export async function resolveFeeModeForToken(
  client: PublicClient,
  chain: readonly `0x${string}`[],
  token: `0x${string}`,
  knownPool?: string | null
): Promise<TokenFeeMode> {
  const { pool, vault } = await rewardTargetsOf(client, chain, token);

  const candidates = [knownPool ?? ZERO, pool, vault].filter(
    (a, i, all) => a.toLowerCase() !== ZERO && all.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i
  );
  let mismatch: string | null = null;
  for (const candidate of candidates) {
    let locker: `0x${string}`;
    let id: bigint;
    try {
      [locker, id] = await Promise.all([
        client.readContract({ address: candidate as `0x${string}`, abi: rewardTargetAbi, functionName: "feeLocker" }),
        client.readContract({ address: candidate as `0x${string}`, abi: rewardTargetAbi, functionName: "feeLockerPositionId" }),
      ]);
    } catch (err) {
      if (isMissingFunctionError(err)) continue; // an older pool without the getters; try the next candidate
      throw err;
    }
    const pos = await client.readContract({ address: locker, abi: feeLockerPositionsAbi, functionName: "positions", args: [id] });
    if (pos[1].toLowerCase() !== token.toLowerCase()) {
      // A stale candidate (say, the pool recorded under an older locker) must
      // not hide a good one; only report this if none of them matches.
      mismatch ??= `${candidate} points at position ${id} on ${locker}, which belongs to ${pos[1]}`;
      continue;
    }
    const mode = feeModeFor(pos[3], pool, vault);
    if (!mode) return { status: "unresolved", detail: `fee target ${pos[3]} is neither its pool (${pool}) nor its vault (${vault})` };
    return { status: "resolved", mode, via: "locker", target: pos[3] };
  }

  if (mismatch) return { status: "mismatch", detail: mismatch };

  // No reward target could say where it is fed from. Before creator mode a
  // launch could only ever pay stakers, so a launch with a staking pool and no
  // vault in any factory is safe to call that; anything else is not.
  if (pool.toLowerCase() !== ZERO && vault.toLowerCase() === ZERO) {
    return { status: "resolved", mode: "stakers", via: "pre-creator-mode inference", target: pool };
  }
  return { status: "unresolved", detail: `no reward target exposes its locker (pool ${pool}, vault ${vault})` };
}
