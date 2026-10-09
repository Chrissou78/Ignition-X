import type { Address } from "viem";
import type { LaunchRow } from "../api";
import type { V2ChainConfig } from "../../config/v2";
import { poolIdOf, type PoolKey } from "./encode";

export { poolIdOf };
export type { PoolKey };

// Every Ignition X launch token is minted with 18 decimals and a fixed supply of one billion
// (LaunchFactoryV2.TOTAL_SUPPLY); the pair token's own decimals come from the launch row.
export const TOKEN_DECIMALS = 18;
export const TOTAL_SUPPLY = 1_000_000_000;

const BPS = 10_000n;
const BASE_FEE_BPS = 100n;
const PLATFORM_SHARE_BPS = 50n;
const DEST_SHARE_BPS = 50n;

/// The V4 pool key of a V2 launch. Currencies are sorted by address (V4 requires currency0 < currency1;
/// native ETH is the zero address so it is always currency0), the pool fee is 0 because the hook takes the
/// fee itself, and the hook is the chain's Ignition X hook. `poolIdOf` of this key equals `row.pool_id`.
export function poolKeyFor(row: LaunchRow, chain: Pick<V2ChainConfig, "hook">): PoolKey {
  if (!row.pair_currency || row.tick_spacing == null) {
    throw new Error("poolKeyFor needs a V2 launch row (pair_currency and tick_spacing are missing)");
  }
  const a = row.token_address.toLowerCase();
  const b = row.pair_currency.toLowerCase();
  // Equal-length lowercase hex strings sort the same way as the numeric addresses do.
  const tokenFirst = a < b;
  return {
    currency0: (tokenFirst ? row.token_address : row.pair_currency) as Address,
    currency1: (tokenFirst ? row.pair_currency : row.token_address) as Address,
    fee: 0,
    tickSpacing: row.tick_spacing,
    hooks: chain.hook,
  };
}

/// Price of one launch token in the pair token (human units on both sides) at a pool tick. A V4 tick is
/// log base 1.0001 of currency1-per-currency0 in raw units, so when the token is currency0 the price is
/// 1.0001^tick, and when it is currency1 the price is the inverse. The decimal factor converts raw units
/// to whole tokens on both sides.
export function pairPerTokenFromTick(tick: number, tokenIsCurrency0: boolean, pairDecimals: number): number {
  const raw = Math.pow(1.0001, tokenIsCurrency0 ? tick : -tick);
  return raw * Math.pow(10, TOKEN_DECIMALS - pairDecimals);
}

/// How far through its bonding range a launch is, 0 to 100. The whole supply starts as single-sided
/// liquidity at the range edge where the token is cheapest and is sold towards the far edge, so progress is
/// the distance from the start edge. That start edge is the lower tick when the token is currency0 (price
/// rises with the tick) and the upper tick when it is currency1 (price rises as the tick falls). Clamped,
/// because the pool tick can sit outside the range once the whole range has been bought or sold through.
export function bondingPercent(tick: number, rangeLower: number, rangeUpper: number, tokenIsCurrency0: boolean): number {
  const width = rangeUpper - rangeLower;
  if (width <= 0) return 0;
  const done = tokenIsCurrency0 ? tick - rangeLower : rangeUpper - tick;
  return Math.min(100, Math.max(0, (done / width) * 100));
}

/// Snipe-tax rate in bps by whole seconds since the launch (IgnitionXFeeMath.snipeBps): 9900 in the launch
/// second, 6600 in the next, 3300 in the one after, then none. It applies to buys only, in the launched
/// token. A clock before the launch is treated as the launch second, as the contract does.
export function snipeBpsAt(secondsSinceLaunch: number): 9900 | 6600 | 3300 | 0 {
  const elapsed = Math.floor(secondsSinceLaunch);
  if (elapsed <= 0) return 9900;
  if (elapsed === 1) return 6600;
  if (elapsed === 2) return 3300;
  return 0;
}

export type FeeBreakdown = {
  /** The 1% base fee's platform half (0.5% of gross). */
  platform: bigint;
  /** The base fee's destination half (stakers, creator or burn, per the launch). */
  base: bigint;
  /** The creator tax, which takes whatever the two halves leave so the parts always sum to the fee. */
  tax: bigint;
  /** gross minus the whole fee. */
  net: bigint;
};

/// The pair-token fee on an exact-in amount and how it splits, mirroring IgnitionXFeeMath: the fee is
/// floor(gross * (100 + creatorTaxBps) / 1e4); platform and base destination each take floor(fee * 50 /
/// totalBps) and the creator-tax bucket takes the remainder, so rounding dust goes to the creator bucket.
/// `grossPair` is a buy's input or a sell's pool output.
export function feeBreakdown(grossPair: bigint, creatorTaxBps: number): FeeBreakdown {
  const total = BASE_FEE_BPS + BigInt(creatorTaxBps);
  const fee = (grossPair * total) / BPS;
  const platform = (fee * PLATFORM_SHARE_BPS) / total;
  const base = (fee * DEST_SHARE_BPS) / total;
  const tax = fee - platform - base;
  return { platform, base, tax, net: grossPair - fee };
}

/// Which way a swap goes through the pool: a buy pays the pair currency and receives the launch token, a sell
/// the reverse, and `zeroForOne` is true when the currency paid in is the pool's currency0.
export function zeroForOneFor(key: PoolKey, tokenAddress: string, side: "buy" | "sell"): boolean {
  const tokenIsCurrency0 = key.currency0.toLowerCase() === tokenAddress.toLowerCase();
  return side === "buy" ? !tokenIsCurrency0 : tokenIsCurrency0;
}
