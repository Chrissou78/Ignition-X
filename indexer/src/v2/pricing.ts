// What one whole unit of a V2 pair token is worth in ETH at a given block. Every V2 value the site compares
// across pairs (candle prices, volume, graduation) is in ETH, so a USDG or cbBTC amount is converted with
// the same reference the factory itself trusts: the pair's Uniswap V3 pool against WETH, named in the
// factory's `pairConfig(pair).oraclePool` (LaunchFactoryV2.setPair checks that its two tokens are exactly
// the pair and WETH).
//
// Everything is read AT THE SWAP'S BLOCK, the pair config included: the owner can re-point a pair at
// another pool or disable it (oraclePool zero) while its existing launches keep trading, and history must
// be valued against the pool that was the reference when it happened. That needs an RPC with historical
// state for anything older than the node's pruning window (see scripts/backfill-v2.ts).
//
// Two prices:
//  - pairToEth: the pool's spot tick at the block. Candles and swaps.volume_eth use it; a one-block skew
//    there only touches that one candle and that one row.
//  - pairToEthTwap: the pool's mean tick over the last GRADUATION_TWAP_SECONDS, and only when the pool
//    holds at least the pair's minOracleLiquidity, as the factory requires before it prices a launch.
//    Graduation uses it: graduation is sticky, PROBETS markets settle on it, and a reference pool pushed
//    for one block must not be able to graduate a launch for good.
//
// Either returns null, "unpriced", when there is no reference at that block (the pair was not registered
// yet, or was disabled), when a reference read reverts (a pool without enough observations reverts "OLD"),
// or, for the TWAP, when the pool is too thin. The caller still records the swap, without an ETH value.
// A transport failure is not "unpriced" (it would lose the price for good on a passing network error):
// it throws, and the indexer retries the pass. A node that has pruned the block's state also throws, with
// an error isPrunedStateError recognises, so the backfill can say what is wrong.

import { ContractFunctionRevertedError, ContractFunctionZeroDataError, getAddress, type Abi, type Address } from "viem";
import { v2Abis } from "./config.js";

/** The one RPC method pricing needs; viem's PublicClient satisfies it. */
export type PricingClient = {
  readContract: (args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => Promise<unknown>;
};

/**
 * The graduation TWAP window. Shorter than the factory's 30-minute launch TWAP (TWAP_WINDOW) because it
 * values one trade rather than a launch's whole range, but long enough that holding a reference pool off
 * its market for it costs far more than a one-block push.
 */
export const GRADUATION_TWAP_SECONDS = 300;

const ZERO = "0x0000000000000000000000000000000000000000";

const v3PoolAbi = [
  { type: "function", name: "token0", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "token1", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "liquidity", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint128" }] },
  {
    type: "function",
    name: "slot0",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "observationIndex", type: "uint16" },
      { name: "observationCardinality", type: "uint16" },
      { name: "observationCardinalityNext", type: "uint16" },
      { name: "feeProtocol", type: "uint8" },
      { name: "unlocked", type: "bool" },
    ],
  },
  {
    type: "function",
    name: "observe",
    stateMutability: "view",
    inputs: [{ name: "secondsAgos", type: "uint32[]" }],
    outputs: [
      { name: "tickCumulatives", type: "int56[]" },
      { name: "secondsPerLiquidityCumulativeX128s", type: "uint160[]" },
    ],
  },
] as const satisfies Abi;

type PoolMeta = { pairIsToken0: boolean; pairDecimals: number; wethDecimals: number };
type Reference = { pool: Address; minOracleLiquidity: bigint; meta: PoolMeta };

// A pool's tokens and their decimals never change, so they are read once per pool. Everything that can
// change (which pool is the reference, its tick, its liquidity) is cached per block only: several swaps of
// one block, or a swap's candle and graduation, share the reads. The block caches are bounded because the
// indexer runs for weeks; an evicted block is simply read again.
const metas = new Map<string, Promise<PoolMeta>>();
const references = new Map<string, Promise<Reference | null>>();
const spots = new Map<string, Promise<number | null>>();
const twaps = new Map<string, Promise<number | null>>();
const MAX_CACHED = 10_000;
const loggedUnpriced = new Set<string>();

/** Forgets every cached reference and price (for tests, which reuse addresses across fake chains). */
export function resetPairPriceCache(): void {
  for (const m of [metas, references, spots, twaps]) m.clear();
  loggedUnpriced.clear();
}

const messages = (err: unknown): string => {
  const parts: string[] = [];
  const collect = (e: any, depth = 0) => {
    if (!e || depth > 4) return;
    for (const k of ["shortMessage", "message", "details"]) if (typeof e[k] === "string") parts.push(e[k]);
    collect(e.cause, depth + 1);
  };
  collect(err);
  return parts.join(" | ");
};

/** A node that no longer has the state of the block asked about (a non-archive RPC), however it says so. */
export function isPrunedStateError(err: unknown): boolean {
  return /missing trie node|historical state|state (is )?not available|state histor|pruned|header not found/i.test(messages(err));
}

/**
 * A pruned-state refusal that no retry can clear: the node has dropped that block's state for good, so the
 * same read at the same block fails the same way every time. "header not found" is left out on purpose: near
 * the head it is what a lagging backend of a load-balanced RPC answers for a block another backend just
 * reported, and that clears on the next try (see guardV2Pass in ingest.ts).
 */
export function isPermanentPrunedStateError(err: unknown): boolean {
  return /missing trie node|historical state|state (is )?not available|state histor|pruned/i.test(messages(err));
}

/** The call reached the contract and it reverted or returned nothing: a fact about that block, not a fault. */
function isContractFailure(err: unknown): boolean {
  const walk = (err as { walk?: (fn: (e: unknown) => boolean) => unknown } | null)?.walk;
  if (typeof walk === "function" && walk.call(err, (e: unknown) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError)) {
    return true;
  }
  return /execution reverted|reverted|returned no data/i.test(messages(err));
}

/** Runs a reference read; a revert means "unpriced" (null), anything else (pruned state, transport) throws. */
async function orUnpriced<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (!isPrunedStateError(err) && isContractFailure(err)) return null;
    throw err;
  }
}

function cached<T>(m: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = m.get(key);
  if (!p) {
    p = make();
    if (m.size >= MAX_CACHED) m.clear();
    m.set(key, p);
    // A thrown read must not stay cached as a rejected promise; the next pass tries again.
    p.catch(() => m.delete(key));
  }
  return p;
}

function poolMeta(client: PricingClient, pool: Address, pair: Address): Promise<PoolMeta> {
  return cached(metas, pool.toLowerCase(), async () => {
    const [token0, token1] = (await Promise.all([
      client.readContract({ address: pool, abi: v3PoolAbi, functionName: "token0" }),
      client.readContract({ address: pool, abi: v3PoolAbi, functionName: "token1" }),
    ])) as [Address, Address];
    const pairIsToken0 = getAddress(token0) === getAddress(pair);
    const weth = pairIsToken0 ? token1 : token0;
    const [pairDecimals, wethDecimals] = (await Promise.all([
      client.readContract({ address: pair, abi: v2Abis.erc20 as Abi, functionName: "decimals" }),
      client.readContract({ address: weth, abi: v2Abis.erc20 as Abi, functionName: "decimals" }),
    ])) as [number | bigint, number | bigint];
    return { pairIsToken0, pairDecimals: Number(pairDecimals), wethDecimals: Number(wethDecimals) };
  });
}

/** The pair's reference pool as the factory named it at `blockNumber`, or null if it named none. */
function referenceAt(client: PricingClient, factory: Address, pair: Address, blockNumber: bigint): Promise<Reference | null> {
  return cached(references, `${factory.toLowerCase()}:${pair.toLowerCase()}:${blockNumber}`, async () => {
    const cfg = (await orUnpriced(() =>
      client.readContract({ address: factory, abi: v2Abis.factory as Abi, functionName: "pairConfig", args: [pair], blockNumber }),
    )) as { oraclePool: Address; minOracleLiquidity: bigint } | null;
    if (!cfg || BigInt(cfg.oraclePool) === 0n) return null;
    const pool = getAddress(cfg.oraclePool);
    return { pool, minOracleLiquidity: BigInt(cfg.minOracleLiquidity), meta: await poolMeta(client, pool, pair) };
  });
}

/** ETH per whole pair token from a raw V3 tick (token1 per token0, raw units). */
function priceFromTick(tick: number, meta: PoolMeta): number {
  const rawToken1PerToken0 = Math.pow(1.0001, tick);
  const rawWethPerRawPair = meta.pairIsToken0 ? rawToken1PerToken0 : 1 / rawToken1PerToken0;
  return rawWethPerRawPair * Math.pow(10, meta.pairDecimals - meta.wethDecimals);
}

function logUnpriced(pair: Address, what: string, blockNumber: bigint) {
  const key = `${pair.toLowerCase()}:${what}`;
  if (loggedUnpriced.has(key)) return;
  loggedUnpriced.add(key);
  console.warn(`[v2] ${pair} has no usable ${what} at block ${blockNumber}; its swaps are recorded without that ETH value (logged once per pair)`);
}

/**
 * ETH per whole unit of `pair` at `blockNumber`, from the reference pool's spot tick: exactly 1 for native
 * ETH (the zero address), null when unpriced. A V3 tick prices token1 in token0, raw units: 1.0001^tick.
 * With the pair as token0 that is raw WETH per raw pair; as token1 it is the inverse. Either way, scaling
 * by 10^(pair decimals - WETH decimals) turns raw-per-raw into ETH per whole pair token.
 */
export async function pairToEth(client: PricingClient, pair: Address, blockNumber: bigint, factory: Address): Promise<number | null> {
  if (BigInt(pair) === 0n) return 1;
  const price = await cached(spots, `${factory.toLowerCase()}:${pair.toLowerCase()}:${blockNumber}`, async () => {
    const ref = await referenceAt(client, factory, pair, blockNumber);
    if (!ref) return null;
    const slot0 = (await orUnpriced(() => client.readContract({ address: ref.pool, abi: v3PoolAbi, functionName: "slot0", blockNumber }))) as
      | readonly unknown[]
      | null;
    return slot0 ? priceFromTick(Number(slot0[1]), ref.meta) : null;
  });
  if (price === null) logUnpriced(pair, "spot price", blockNumber);
  return price;
}

/**
 * The same, from the reference pool's mean tick over the GRADUATION_TWAP_SECONDS before `blockNumber`
 * (rounded toward negative infinity, as LaunchFactoryV2._meanTick rounds it), and null when the pool's
 * in-range liquidity is below the pair's minOracleLiquidity or its observations do not reach back that far.
 */
export async function pairToEthTwap(client: PricingClient, pair: Address, blockNumber: bigint, factory: Address): Promise<number | null> {
  if (BigInt(pair) === 0n) return 1;
  const price = await cached(twaps, `${factory.toLowerCase()}:${pair.toLowerCase()}:${blockNumber}`, async () => {
    const ref = await referenceAt(client, factory, pair, blockNumber);
    if (!ref) return null;
    const liquidity = (await orUnpriced(() => client.readContract({ address: ref.pool, abi: v3PoolAbi, functionName: "liquidity", blockNumber }))) as
      | bigint
      | null;
    if (liquidity === null || BigInt(liquidity) < ref.minOracleLiquidity) return null;
    const observed = (await orUnpriced(() =>
      client.readContract({ address: ref.pool, abi: v3PoolAbi, functionName: "observe", args: [[GRADUATION_TWAP_SECONDS, 0]], blockNumber }),
    )) as readonly [readonly bigint[], readonly bigint[]] | null;
    if (!observed || observed[0].length !== 2) return null;
    return priceFromTick(meanTick(BigInt(observed[0][0]), BigInt(observed[0][1]), GRADUATION_TWAP_SECONDS), ref.meta);
  });
  if (price === null) logUnpriced(pair, "graduation TWAP", blockNumber);
  return price;
}

/** The arithmetic mean tick between two tick cumulatives, rounded toward negative infinity (Uniswap's OracleLibrary.consult). */
export function meanTick(cumulativeThen: bigint, cumulativeNow: bigint, seconds: number): number {
  const window = BigInt(seconds);
  const delta = cumulativeNow - cumulativeThen;
  let mean = delta / window;
  if (delta < 0n && delta % window !== 0n) mean -= 1n;
  return Number(mean);
}
