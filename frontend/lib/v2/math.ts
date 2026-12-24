import type { Address } from "viem";
import type { LaunchRow } from "../api";
import type { V2ChainConfig } from "../../config/v2";
import { poolIdOf, type PoolKey } from "./encode";

export { poolIdOf };
export type { PoolKey };

// Every Ignition X launch token is minted with 18 decimals and a fixed supply of one billion
// (LaunchFactoryV2.TOTAL_SUPPLY); the pair token's own decimals come from the launch row.
export const TOKEN_DECIMALS = 18;
// The generated ABI exposes TOTAL_SUPPLY() but not its value, so this is a copy; math.test.mts asserts it equals
// the constant in the contract source.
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

/// poolKeyFor, refused unless the key hashes to the row's own pool id. The key is rebuilt from indexed columns
/// (the currencies, tick_spacing) plus the configured hook; if any of them is wrong it names a different pool,
/// and a swap, quote or distribute against it would trade on the wrong pool or revert. Every caller that sends a
/// pool key builds it here and refuses with the returned message instead of sending. Never throws, so a hook can
/// call it while rendering.
export function checkedPoolKey(
  row: LaunchRow,
  chain: Pick<V2ChainConfig, "hook">,
): { key: PoolKey; error: null } | { key: undefined; error: string } {
  let key: PoolKey;
  try {
    key = poolKeyFor(row, chain);
  } catch (e) {
    return { key: undefined, error: (e as Error).message };
  }
  const id = poolIdOf(key);
  if (!row.pool_id || id.toLowerCase() !== row.pool_id.toLowerCase()) {
    return {
      key: undefined,
      error:
        `The pool key built for ${row.symbol} (tick spacing ${key.tickSpacing}) does not match its pool id ` +
        `${row.pool_id ?? "(none)"}, so nothing was sent. The token's indexed data looks wrong; please report it.`,
    };
  }
  return { key, error: null };
}

/// Price of one launch token in the pair token (human units on both sides) at a pool tick. A V4 tick is
/// log base 1.0001 of currency1-per-currency0 in raw units, so when the token is currency0 the price is
/// 1.0001^tick, and when it is currency1 the price is the inverse. The decimal factor converts raw units
/// to whole tokens on both sides.
export function pairPerTokenFromTick(tick: number, tokenIsCurrency0: boolean, pairDecimals: number): number {
  const raw = Math.pow(1.0001, tokenIsCurrency0 ? tick : -tick);
  return raw * Math.pow(10, TOKEN_DECIMALS - pairDecimals);
}

/// How far through its launch range a launch's pool price is, 0 to 100. This is NOT graduation progress: a
/// launch graduates at 4.2 ETH of value collected (lib/v2/tokenPage.ts v2GraduationProgress), long before the
/// far edge, so the token page shows this only as a labelled secondary figure. The whole supply starts as
/// single-sided liquidity at the range edge where the token is cheapest and is sold towards the far edge, so
/// this is the distance from the start edge. That start edge is the lower tick when the token is currency0 (price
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

const WETH_DECIMALS = 18;
const MAX_UINT160 = (1n << 160n) - 1n;

/// ETH per whole unit of the pair token, from the `meanTick` that `factory.previewRange` (and the launch event)
/// reports: the reference Uniswap V3 pool's 30-minute mean tick of {pair, WETH}, in that pool's own token
/// order, and 0 for native ETH. A V3 tick is token1-per-token0 in raw units, and the pool sorts its tokens by
/// address, so the pair is token0 exactly when its address sorts below WETH's. With the pair as token0 the
/// tick is raw WETH per raw pair (1.0001^tick); as token1 it is the inverse. The decimals factor turns
/// raw-per-raw into ETH per whole pair token. Native ETH is its own unit: 1. This is the conversion the
/// indexer applies (indexer/src/v2/pricing.ts priceFromTick), kept identical so the site and the stored
/// prices agree.
export function ethPerPairFromMeanTick(meanTick: number, pair: string, weth: string, pairDecimals: number): number {
  if (/^0x0{40}$/i.test(pair)) return 1;
  const pairIsToken0 = pair.toLowerCase() < weth.toLowerCase();
  return Math.pow(1.0001, pairIsToken0 ? meanTick : -meanTick) * Math.pow(10, pairDecimals - WETH_DECIMALS);
}

/// The fully diluted market cap a launch against a pair would start at, from the factory's `previewRange`
/// (which is for a token that sorts after its pair, so the pool starts at `tickUpper`; a token that sorts
/// first gets the mirrored range and the same price). `pair` is in whole pair-token units and `eth` is the
/// same value in ETH, which is the unit every pair's launch is priced to (about 1.045 ETH).
export function startMarketCap(
  range: { tickUpper: number; meanTick: number },
  pair: string,
  weth: string,
  pairDecimals: number,
): { pair: number; eth: number } {
  const inPair = pairPerTokenFromTick(range.tickUpper, false, pairDecimals) * TOTAL_SUPPLY;
  return { pair: inPair, eth: inPair * ethPerPairFromMeanTick(range.meanTick, pair, weth, pairDecimals) };
}

/// The minimum output to sign: a quote less a slippage tolerance in basis points. The tolerance is clamped to
/// 0-10000 so a bad input (negative, over 100%, not a number) can only make the floor stricter or zero, never
/// a negative or oversized one; a non-finite tolerance is treated as none, the strictest floor.
export function slippageMinOut(amountOut: bigint, slippageBps: number): bigint {
  const bps = Number.isFinite(slippageBps) ? Math.min(10_000, Math.max(0, Math.floor(slippageBps))) : 0;
  return (amountOut * BigInt(10_000 - bps)) / 10_000n;
}

/// Refuses a swap that must not be sent: no amount, or no minimum output. A zero `minOut` would accept any
/// output (a sandwich could take everything), so it means "no quote yet" and must never reach a wallet.
export function assertSwapParams({ amountIn, minOut }: { amountIn: bigint; minOut: bigint }): void {
  if (amountIn <= 0n || amountIn > MAX_UINT160) throw new Error("Enter an amount first.");
  if (minOut <= 0n) throw new Error("No quote yet.");
}

/// Whether Permit2's allowance of the router for this token must be (re)approved before a swap: the amount
/// falls short, or it expires before the swap's own deadline (so it cannot lapse while the swap is pending).
export function permit2NeedsApproval(
  current: { amount: bigint; expiration: number },
  amountIn: bigint,
  nowSeconds: number,
  swapDeadlineSeconds: number,
): boolean {
  return current.amount < amountIn || current.expiration < nowSeconds + swapDeadlineSeconds;
}
