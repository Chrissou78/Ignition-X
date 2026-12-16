import { formatUnits } from "viem";
import type { LaunchRow } from "../api";
import { GRADUATION_ETH_THRESHOLD } from "../launchConstants";
import { ethPerPairFromMeanTick, feeBreakdown, pairPerTokenFromTick, slippageMinOut, snipeBpsAt, TOKEN_DECIMALS, TOTAL_SUPPLY, type FeeBreakdown } from "./math";

// The pure arithmetic behind the V2 token page: market cap and its source, a trade's fee preview, a V4 swap row
// as a trade, and the launch's safety facts. Kept out of the components so it can be tested without React or a
// chain.

const ZERO = /^0x0{40}$/i;
const BPS = 10_000n;
const BASE_FEE_BPS = 100;

/** Native ETH is the zero address in a V4 pool key. */
export const isNativePair = (pair: string | null | undefined): boolean => !!pair && ZERO.test(pair);

/** A V2 launch row has every column the token page reads; a V1 row or a half-written one does not. */
export function isCompleteV2Row(row: LaunchRow): boolean {
  return (
    row.version === 2 &&
    !!row.pool_id &&
    !!row.pair_currency &&
    row.pair_decimals != null &&
    row.token_is_currency0 != null &&
    row.tick_spacing != null &&
    row.range_tick_lower != null &&
    row.range_tick_upper != null
  );
}

/// The range edge a launch starts at, where the token is cheapest: the lower tick when the token is currency0
/// (its price rises with the tick), the upper tick when it is currency1 (its price rises as the tick falls).
export function startEdgeTick(row: Pick<LaunchRow, "token_is_currency0" | "range_tick_lower" | "range_tick_upper">): number {
  return row.token_is_currency0 ? (row.range_tick_lower as number) : (row.range_tick_upper as number);
}

/** Fully diluted market cap in ETH at a pool tick, given ETH per whole pair token. */
export function marketCapEthAtTick(
  tick: number,
  row: Pick<LaunchRow, "token_is_currency0" | "pair_decimals">,
  ethPerPair: number,
): number {
  return pairPerTokenFromTick(tick, !!row.token_is_currency0, row.pair_decimals ?? 18) * ethPerPair * TOTAL_SUPPLY;
}

/// What the launch started at, in ETH: the start edge priced in the pair, converted with the reference pool's
/// mean tick the factory recorded at launch (oracle_mean_tick). This is the 24-hour baseline for a launch that
/// has no older candle, as V1 uses its seeded launch price.
export function startMarketCapEth(row: LaunchRow, weth: string): number | null {
  if (!isCompleteV2Row(row)) return null;
  const ethPerPair = isNativePair(row.pair_currency)
    ? 1
    : row.oracle_mean_tick == null
      ? null
      : ethPerPairFromMeanTick(row.oracle_mean_tick, row.pair_currency as string, weth, row.pair_decimals as number);
  return ethPerPair === null ? null : marketCapEthAtTick(startEdgeTick(row), row, ethPerPair);
}

/// The graduation threshold V1 and V2 share: 4.2 ETH of value collected in the pool (Robinhood's value, the platform
/// default; a chain with its own sets it in config/chainConstants.ts and callers pass graduationThreshold(slug)). The
/// indexer graduates a launch on the same constant (indexer/src/v2/store.ts GRADUATION_ETH_THRESHOLD;
/// tokenPage.test.mts checks they agree), and PROBETS settles on that sticky flag.
export const V2_GRADUATION_ETH = GRADUATION_ETH_THRESHOLD;

/// The ETH market cap at which the pool has collected `thresholdEth`, for the chart's graduation line. The hook accepts
/// exactly one liquidity position per pool (the launch's own, the whole supply over the launch range), so the pair
/// amount in the pool fixes the price: sqrtP = sqrtP_start + collected / L. Exact for a pair that is the native
/// currency. Any other pair is converted with the reference price recorded at launch, so the line stays put, and is
/// approximate once the pair has moved against ETH. Null when the row is incomplete or the range ends first.
export function graduationMarketCapEth(row: LaunchRow, thresholdEth: number, weth: string): number | null {
  if (!isCompleteV2Row(row) || !(thresholdEth > 0)) return null;
  const decimals = row.pair_decimals as number;
  const ethPerPair = isNativePair(row.pair_currency)
    ? 1
    : row.oracle_mean_tick == null
      ? null
      : ethPerPairFromMeanTick(row.oracle_mean_tick, row.pair_currency as string, weth, decimals);
  if (!ethPerPair) return null;
  const isC0 = !!row.token_is_currency0;
  const sqrtAt = (tick: number) => Math.sqrt(pairPerTokenFromTick(tick, isC0, decimals));
  const start = sqrtAt(startEdgeTick(row));
  const end = sqrtAt((isC0 ? row.range_tick_upper : row.range_tick_lower) as number);
  if (!(end > start)) return null;
  const liquidity = (TOTAL_SUPPLY * start * end) / (end - start);
  const sqrtP = start + thresholdEth / ethPerPair / liquidity;
  return sqrtP > end ? null : sqrtP * sqrtP * ethPerPair * TOTAL_SUPPLY;
}

export type V2GraduationProgress = {
  /** 0 to 100 toward graduation; 100 once graduated; null while the running total is unknown. */
  percent: number | null;
  /** The ETH value collected in the pool so far (launches.eth_collected_running); null when not selected. */
  ethValue: number | null;
  thresholdEth: number;
  graduated: boolean;
};

/// A V2 launch's progress toward graduation, the figure the token page's bar shows. Graduation is the indexer's
/// sticky flag, set when the pool has collected 4.2 ETH of value (eth_collected_running, which every swap moves
/// by the pool's pair-side change, in ETH), and PROBETS markets settle on it. So the bar is that total over the
/// threshold, capped at 100, and 100 once `graduated`, as V1's bar relates to the same 4.2 ETH. How far the pool
/// tick has moved through the launch's whole 160,800-tick range is a different and much slower measure (a launch
/// graduates about a fifth of the way through it), so it is never the bar, only a labelled secondary figure.
export function v2GraduationProgress(
  row: Pick<LaunchRow, "graduated" | "eth_collected_running">,
  thresholdEth: number = V2_GRADUATION_ETH,
): V2GraduationProgress {
  const raw = row.eth_collected_running;
  const n = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
  const ethValue = Number.isFinite(n) ? n : null;
  const graduated = !!row.graduated;
  const percent = graduated ? 100 : ethValue === null || thresholdEth <= 0 ? null : Math.min(100, Math.max(0, (ethValue / thresholdEth) * 100));
  return { percent, ethValue, thresholdEth, graduated };
}

/// A V2 row's bonding figure and graduation state for the home list, from the same progress the token page's bar
/// shows. `graduating` mirrors V1's list status: not yet graduated and at least `graduatingEth` collected (the
/// caller passes the threshold V1 uses, so both launchpads share one definition). A row whose running total is
/// unknown has 0 % and is not graduating.
export function v2ListBonding(
  row: Pick<LaunchRow, "graduated" | "eth_collected_running">,
  graduatingEth: number,
  thresholdEth: number = V2_GRADUATION_ETH,
): { bondingPct: number; graduated: boolean; graduating: boolean } {
  const p = v2GraduationProgress(row, thresholdEth);
  return {
    bondingPct: p.percent ?? 0,
    graduated: p.graduated,
    graduating: !p.graduated && p.ethValue !== null && p.ethValue >= graduatingEth,
  };
}

/// How often the token page re-reads a V2 launch row so its bar follows `eth_collected_running`: a short interval
/// while the launch is not graduated, none otherwise (graduation is sticky) and none for anything but a V2 row, so
/// a V1 token query keeps its plain 30 s staleness.
export const V2_TOKEN_REFETCH_MS = 10_000;
export function v2TokenRefetchInterval(row: { version?: 1 | 2 | null; graduated?: boolean | null } | null | undefined): number | false {
  return row && row.version === 2 && !row.graduated ? V2_TOKEN_REFETCH_MS : false;
}

export type MarketCapSource = "pool" | "candle" | "reference-pool";

/// Picks the ETH market cap the page shows and says where it came from.
///  - An ETH pair is priced exactly from the live pool tick: no conversion is needed.
///  - Any other pair needs the pair's price in ETH. The indexer's latest candle close is already the ETH market
///    cap (pair price from the swap's tick times the pair's ETH price at that block, times the supply), so it is
///    used when there is one. A V4 pool's tick only moves on a swap, so the latest candle is current up to the
///    indexer's few seconds of lag.
///  - With no candle yet, the live pool tick is converted with the pair's reference V3 pool spot price
///    (`refEthPerPair`, from factory.pairConfig(pair).oraclePool and its slot0).
export function resolveMarketCapEth(input: {
  row: LaunchRow;
  tick: number | undefined;
  candleClose: number | undefined;
  refEthPerPair: number | undefined;
}): { marketCapEth: number | null; source: MarketCapSource | null } {
  const { row, tick, candleClose, refEthPerPair } = input;
  if (isNativePair(row.pair_currency)) {
    return tick === undefined ? { marketCapEth: null, source: null } : { marketCapEth: marketCapEthAtTick(tick, row, 1), source: "pool" };
  }
  if (candleClose !== undefined && Number.isFinite(candleClose) && candleClose > 0) return { marketCapEth: candleClose, source: "candle" };
  if (tick !== undefined && refEthPerPair !== undefined && refEthPerPair > 0) {
    return { marketCapEth: marketCapEthAtTick(tick, row, refEthPerPair), source: "reference-pool" };
  }
  return { marketCapEth: null, source: null };
}

export type TradeFeePreview = FeeBreakdown & {
  /** The pair amount the fee is taken from: a buy's input, a sell's pool output. */
  gross: bigint;
  /** The fee rate in bps: the 1% base plus the creator tax. */
  totalBps: number;
};

/// The pair-token fee of a trade the way the hook takes it. A buy pays it out of its input (known exactly). A
/// sell pays it out of the pool's output, and the Quoter returns what is left after it, so the gross is
/// reconstructed from that net (net = gross - floor(gross * bps / 1e4)); it can be a unit off from the
/// contract's, which only matters for display.
export function tradeFeePreview(side: "buy" | "sell", amountIn: bigint, amountOut: bigint | undefined, creatorTaxBps: number): TradeFeePreview | null {
  const totalBps = BASE_FEE_BPS + creatorTaxBps;
  let gross: bigint;
  if (side === "buy") {
    if (amountIn <= 0n) return null;
    gross = amountIn;
  } else {
    if (amountOut === undefined || amountOut <= 0n) return null;
    // The smallest gross whose net is at least the quoted output. Because the fee is floored, net lies between
    // gross * keep / 1e4 and that plus one, so (net - 1) * 1e4 / keep is a lower bound and a couple of steps up
    // from it reach the answer. Two grosses can share a net; the smaller is shown.
    const keep = BPS - BigInt(totalBps);
    gross = ((amountOut - 1n) * BPS) / keep;
    while (feeBreakdown(gross, creatorTaxBps).net < amountOut) gross += 1n;
  }
  return { ...feeBreakdown(gross, creatorTaxBps), gross, totalBps };
}

// ------------------------------------------------------------------------------------------------------------------
// Trades
// ------------------------------------------------------------------------------------------------------------------

export type V2SwapDbRow = {
  wallet: string | null;
  amount0: string;
  amount1: string;
  tx_hash: string;
  timestamp: string;
  block_number: string | null;
  log_index: number | null;
  is_fee_liquidation?: boolean;
  fee_platform?: string | null;
  fee_base?: string | null;
  fee_tax?: string | null;
  snipe_tax_tokens?: string | null;
  volume_eth?: number | string | null;
};

export type V2Trade = {
  type: "buy" | "sell";
  wallet: string;
  /** Tokens the trader received (a buy, after any snipe tax) or sold. */
  tokenAmount: number;
  /** Pair tokens the trader paid (a buy, fee included) or received (a sell, fee taken), in the pair's own units. */
  pairAmount: number;
  /** The same as `pairAmount` in ETH, or null when the indexer had no ETH price for the pair at that block. */
  ethAmount: number | null;
  /** Launched tokens kept by the snipe tax on this buy (0 outside the first three seconds or when exempt). */
  snipeTaxTokens: number;
  txHash: string;
  timestamp: string;
  blockNumber: string | null;
  logIndex: number | null;
};

const big = (v: string | null | undefined) => (v ? BigInt(v) : 0n);
const absBig = (v: bigint) => (v < 0n ? -v : v);

/// A V2 swap row as the trader saw it. V4's Swap amounts are the swapper's deltas, the opposite sign of V3's pool
/// deltas that V1 rows hold: the token amount is positive on a buy (received) and negative on a sell (paid). The
/// pair amount in the event is net of the hook's fee on a buy (the trader paid that plus the fee) and gross on a
/// sell (the trader got that less the fee), and the snipe tax was taken from a buy's token output after the event.
/// A buy-back (no wallet) is the protocol, not a trade.
export function mapV2Swap(s: V2SwapDbRow, tokenIsCurrency0: boolean, pairDecimals: number): V2Trade | null {
  if (!s.wallet) return null;
  const tokenRaw = BigInt(tokenIsCurrency0 ? s.amount0 : s.amount1);
  const pairRaw = absBig(BigInt(tokenIsCurrency0 ? s.amount1 : s.amount0));
  const fee = big(s.fee_platform) + big(s.fee_base) + big(s.fee_tax);
  const snipe = big(s.snipe_tax_tokens);
  const isBuy = tokenRaw > 0n;
  const tokensRaw = isBuy ? tokenRaw - snipe : absBig(tokenRaw);
  const gross = isBuy ? pairRaw + fee : pairRaw;
  const traderPair = isBuy ? pairRaw + fee : pairRaw - fee;
  const volumeEth = s.volume_eth == null ? null : Number(s.volume_eth);
  const grossUnits = Number(formatUnits(gross, pairDecimals));
  const pairAmount = Number(formatUnits(traderPair, pairDecimals));
  const ethAmount = volumeEth !== null && Number.isFinite(volumeEth) && grossUnits > 0 ? (pairAmount * volumeEth) / grossUnits : null;
  return {
    type: isBuy ? "buy" : "sell",
    wallet: s.wallet,
    tokenAmount: Number(formatUnits(tokensRaw < 0n ? 0n : tokensRaw, TOKEN_DECIMALS)),
    pairAmount,
    ethAmount,
    snipeTaxTokens: Number(formatUnits(snipe, TOKEN_DECIMALS)),
    txHash: s.tx_hash,
    timestamp: s.timestamp,
    blockNumber: s.block_number ?? null,
    logIndex: s.log_index ?? null,
  };
}

// ------------------------------------------------------------------------------------------------------------------
// Safety
// ------------------------------------------------------------------------------------------------------------------

/** The snipe window: buys pay the snipe tax while fewer than this many whole seconds have passed since launch. */
export const SNIPE_WINDOW_SECONDS = 3;

export type WhitelistBuys = {
  wallet: string;
  buys: number;
  /** Tokens received in the first three seconds. */
  tokens: number;
  /** What they paid, in the pair's own units. */
  pairPaid: number;
  /** Share of the total supply, in percent. */
  percentOfSupply: number;
};

export type V2Safety = {
  creatorTaxBps: number;
  baseDest: number | null;
  taxDest: number | null;
  whitelist: WhitelistBuys[];
  /** The creator's snipe-exempt first buy, made in the launch transaction, or null when there was none. */
  firstBuy: { pairAmount: number; tokens: number; percentOfSupply: number } | null;
  /** Launched tokens kept by the snipe tax across every buy of the launch. */
  snipeTaxTokens: number;
  snipeTaxPercentOfSupply: number;
  /** How many buys paid it. */
  snipeTaxedBuys: number;
  stealth: { until: Date; active: boolean } | null;
};

/// The facts the safety panel shows, from the launch row, its whitelist and its swaps in the first three seconds
/// (the only seconds a snipe tax or a whitelist exemption can apply). A whitelisted wallet's buys count when
/// their block time is before launch + 3 s, which is exactly the hook's window (whole seconds since launch < 3).
/// The wallet on a swap row is the transaction's sender, the same account the hook exempts behind a router.
export function summarizeSafety(row: LaunchRow, whitelist: string[], earlySwaps: V2SwapDbRow[], nowMs: number): V2Safety {
  const launchMs = new Date(row.timestamp).getTime();
  const tokenIsCurrency0 = !!row.token_is_currency0;
  const pairDecimals = row.pair_decimals ?? 18;
  const pct = (tokens: number) => (tokens / TOTAL_SUPPLY) * 100;

  const trades = earlySwaps
    .filter((s) => new Date(s.timestamp).getTime() < launchMs + SNIPE_WINDOW_SECONDS * 1000)
    .map((s) => mapV2Swap(s, tokenIsCurrency0, pairDecimals))
    .filter((t): t is V2Trade => t !== null);

  const byWallet = new Map<string, WhitelistBuys>();
  for (const w of whitelist) byWallet.set(w.toLowerCase(), { wallet: w, buys: 0, tokens: 0, pairPaid: 0, percentOfSupply: 0 });
  for (const t of trades) {
    if (t.type !== "buy") continue;
    const entry = byWallet.get(t.wallet.toLowerCase());
    if (!entry) continue;
    // The creator's first buy is its own line below, even when the creator is also whitelisted.
    if (row.tx_hash && t.txHash.toLowerCase() === row.tx_hash.toLowerCase()) continue;
    entry.buys += 1;
    entry.tokens += t.tokenAmount;
    entry.pairPaid += t.pairAmount;
  }
  for (const e of byWallet.values()) e.percentOfSupply = pct(e.tokens);

  const firstBuyRaw = big(row.first_buy_amount);
  const firstTokensRaw = big(row.first_buy_tokens_out);
  const firstBuy = firstBuyRaw > 0n
    ? (() => {
        const tokens = Number(formatUnits(firstTokensRaw, TOKEN_DECIMALS));
        return { pairAmount: Number(formatUnits(firstBuyRaw, pairDecimals)), tokens, percentOfSupply: pct(tokens) };
      })()
    : null;

  const snipeTaxed = trades.filter((t) => t.snipeTaxTokens > 0);
  const snipeTaxTokens = snipeTaxed.reduce((sum, t) => sum + t.snipeTaxTokens, 0);

  // The indexer writes stealth_until = launch time + the stealth minutes, so a launch without stealth has it
  // equal to the launch time.
  const until = row.stealth_until ? new Date(row.stealth_until) : null;
  const stealth = until && until.getTime() > launchMs ? { until, active: nowMs < until.getTime() } : null;

  return {
    creatorTaxBps: row.creator_tax_bps ?? 0,
    baseDest: row.base_dest ?? null,
    taxDest: row.tax_dest ?? null,
    whitelist: [...byWallet.values()],
    firstBuy,
    snipeTaxTokens,
    snipeTaxPercentOfSupply: pct(snipeTaxTokens),
    snipeTaxedBuys: snipeTaxed.length,
    stealth,
  };
}

/// The snipe rate a non-whitelisted buy would pay at a moment, and the whole seconds left in the window, or null
/// once it is over. Pass the chain's time (a block timestamp × 1000): the hook decides by block time, and the
/// browser clock can be seconds off it.
export function snipeWindowAt(launchTimestamp: string, nowMs: number): { bps: 9900 | 6600 | 3300; secondsLeft: number } | null {
  const elapsed = (nowMs - new Date(launchTimestamp).getTime()) / 1000;
  const bps = snipeBpsAt(elapsed);
  if (bps === 0) return null;
  return { bps, secondsLeft: Math.max(1, SNIPE_WINDOW_SECONDS - Math.max(0, Math.floor(elapsed))) };
}

/// The snipe rate the hook applies in a block, from that block's timestamp and the launch's block time (the row's
/// timestamp), both in whole seconds as the chain keeps them: IgnitionXFeeMath.snipeBps(launchTs, block.timestamp).
export function snipeBpsAtBlock(launchTimestamp: string, blockTimestampSec: number): 9900 | 6600 | 3300 | 0 {
  return snipeBpsAt(blockTimestampSec - Math.floor(new Date(launchTimestamp).getTime() / 1000));
}

/// The output a buy quoted at a snipe rate would have had untaxed. The hook keeps tax = floor(out * bps / 1e4)
/// of the token output (IgnitionXHook._snipeTax via IgnitionXFeeMath.feeOnGross), so the quote is
/// out - floor(out * bps / 1e4). Several outputs can give the same quote (up to 1e4 / (1e4 - bps), so 100 units
/// at 99%); the smallest one is returned, which never overstates what the pool pays out and so can only make a
/// slippage floor built on it looser, never one the real swap could miss.
export function untaxedOutput(quoted: bigint, snipeBps: number): bigint {
  if (snipeBps <= 0 || quoted <= 0n) return quoted;
  const bps = BigInt(snipeBps);
  const keep = BPS - bps;
  // net <= out * keep / 1e4 + 1, so (quoted - 1) * 1e4 / keep is a lower bound; step up to the first match.
  let out = ((quoted - 1n) * BPS) / keep;
  while (out - (out * bps) / BPS < quoted) out += 1n;
  return out;
}

/// The minimum output to sign for a trade, taking the snipe tax into account. The V4 Quoter swaps as itself,
/// not through an allowlisted router, so inside the window its quote is always taxed, even for a whitelisted
/// wallet. Building the floor on that taxed quote would let a buy fill at 99% tax with nothing to stop it, so:
///  - a sell, or a quote taken outside the window: the quote is the real output, normal slippage on it;
///  - a whitelisted wallet: it pays no snipe tax, so the untaxed output is its real output;
///  - anyone else: the floor is still the untaxed output by default, so a taxed buy reverts instead of filling,
///    unless they chose to buy anyway, which puts the floor on the taxed quote for that one swap.
/// Whether "buy anyway" is in force: only when the trader chose it, the quote is inside the window and the wallet
/// is not whitelisted (which has no tax to accept). The panel's toggle starts off and is cleared after every swap
/// and once the window is over; this keeps a stale choice from ever reaching a floor outside the window.
export function effectiveBuyAnyway(chosen: boolean, quoteSnipeBps: number, whitelisted: boolean): boolean {
  return chosen && quoteSnipeBps > 0 && !whitelisted;
}

export function snipeAwareMinOut(input: {
  side: "buy" | "sell";
  quoted: bigint;
  quoteSnipeBps: number;
  whitelisted: boolean;
  buyAnyway: boolean;
  slippageBps: number;
}): { minOut: bigint; expectedOut: bigint; floorOn: "quote" | "untaxed" | "taxed" } {
  const { side, quoted, quoteSnipeBps, whitelisted, buyAnyway, slippageBps } = input;
  if (side === "sell" || quoteSnipeBps <= 0) return { minOut: slippageMinOut(quoted, slippageBps), expectedOut: quoted, floorOn: "quote" };
  const untaxed = untaxedOutput(quoted, quoteSnipeBps);
  if (whitelisted) return { minOut: slippageMinOut(untaxed, slippageBps), expectedOut: untaxed, floorOn: "untaxed" };
  if (buyAnyway) return { minOut: slippageMinOut(quoted, slippageBps), expectedOut: quoted, floorOn: "taxed" };
  return { minOut: slippageMinOut(untaxed, slippageBps), expectedOut: quoted, floorOn: "untaxed" };
}
