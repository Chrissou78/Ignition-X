// What one whole unit of a V2 pair token is worth in ETH at a given block. Every V2 value the site compares
// across pairs (candle prices, volume, graduation) is in ETH, so a USDG or cbBTC amount is converted with
// the same reference the factory itself trusts: the pair's Uniswap V3 pool against WETH, named in the
// factory's `pairConfig(pair).oraclePool` (LaunchFactoryV2.setPair checks that its two tokens are exactly
// the pair and WETH). The spot tick at the swap's block is used, not the factory's 30-minute mean: the
// indexer values what a trade was worth when it happened.

import { getAddress, type Abi, type Address } from "viem";
import { v2Abis } from "./config.js";

/** The one RPC method pricing needs; viem's PublicClient satisfies it. */
export type PricingClient = {
  readContract: (args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => Promise<unknown>;
};

const ZERO = "0x0000000000000000000000000000000000000000";

// The three reads of a Uniswap V3 pool this needs. slot0's other fields are irrelevant here.
const v3PoolAbi = [
  { type: "function", name: "token0", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "token1", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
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
] as const satisfies Abi;

type Reference = { pool: Address; pairIsToken0: boolean; pairDecimals: number; wethDecimals: number };

// The reference pool of a pair and both tokens' decimals never change for a registered pair, so they are
// read once per (factory, pair). Prices are cached per (factory, pair, block): several swaps of one block,
// or a swap and its candle and graduation, share one slot0 read. The price cache is bounded because the
// indexer runs for weeks; a block it evicted is simply read again.
const references = new Map<string, Promise<Reference>>();
const prices = new Map<string, Promise<number>>();
const MAX_CACHED_PRICES = 10_000;

/** Forgets every cached reference pool and price (for tests, which reuse addresses across fake chains). */
export function resetPairPriceCache(): void {
  references.clear();
  prices.clear();
}

async function reference(client: PricingClient, factory: Address, pair: Address): Promise<Reference> {
  const cfg = (await client.readContract({
    address: factory,
    abi: v2Abis.factory as Abi,
    functionName: "pairConfig",
    args: [pair],
  })) as { oraclePool: Address };
  const pool = getAddress(cfg.oraclePool);
  if (pool === ZERO) throw new Error(`pairToEth: ${pair} has no reference pool in the factory's pair config`);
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
  return { pool, pairIsToken0, pairDecimals: Number(pairDecimals), wethDecimals: Number(wethDecimals) };
}

/**
 * ETH per whole unit of `pair` at `blockNumber`: exactly 1 for native ETH (the zero address), otherwise
 * from the reference pool's tick. A V3 tick prices token1 in token0, raw units: 1.0001^tick. With the pair
 * as token0 that is raw WETH per raw pair; as token1 it is the inverse. Either way, scaling by
 * 10^(pair decimals - WETH decimals) turns raw-per-raw into ETH per whole pair token.
 */
export async function pairToEth(client: PricingClient, pair: Address, blockNumber: bigint, factory: Address): Promise<number> {
  if (BigInt(pair) === 0n) return 1;

  const refKey = `${factory.toLowerCase()}:${pair.toLowerCase()}`;
  let ref = references.get(refKey);
  if (!ref) {
    ref = reference(client, factory, pair);
    references.set(refKey, ref);
    // A failed read must not stay cached as a rejected promise; the next pass tries again.
    ref.catch(() => references.delete(refKey));
  }

  const priceKey = `${refKey}:${blockNumber}`;
  let price = prices.get(priceKey);
  if (!price) {
    price = (async () => {
      const r = await ref!;
      const slot0 = (await client.readContract({ address: r.pool, abi: v3PoolAbi, functionName: "slot0", blockNumber })) as readonly unknown[];
      const tick = Number(slot0[1]);
      const rawToken1PerToken0 = Math.pow(1.0001, tick);
      const rawWethPerRawPair = r.pairIsToken0 ? rawToken1PerToken0 : 1 / rawToken1PerToken0;
      return rawWethPerRawPair * Math.pow(10, r.pairDecimals - r.wethDecimals);
    })();
    if (prices.size >= MAX_CACHED_PRICES) prices.clear();
    prices.set(priceKey, price);
    price.catch(() => prices.delete(priceKey));
  }
  return price;
}
