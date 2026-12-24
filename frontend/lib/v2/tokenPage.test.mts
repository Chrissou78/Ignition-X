// Run: cd frontend && npx tsx lib/v2/tokenPage.test.mts
import type { LaunchRow } from "../api.js";
import { bondingPercent, feeBreakdown, snipeBpsAt } from "./math.js";
import {
  effectiveBuyAnyway, isCompleteV2Row, isNativePair, mapV2Swap, marketCapEthAtTick, resolveMarketCapEth, snipeAwareMinOut,
  snipeBpsAtBlock, snipeWindowAt, startEdgeTick, untaxedOutput,
  graduationMarketCapEth, startMarketCapEth, summarizeSafety, tradeFeePreview, v2GraduationProgress, v2ListBonding, v2TokenRefetchInterval, V2_GRADUATION_ETH,
  V2_TOKEN_REFETCH_MS, type V2SwapDbRow,
} from "./tokenPage.js";
import { readFileSync } from "node:fs";
import { graduationThreshold } from "../launchConstants.js";
import { PREVIEW_LAUNCH_A as A, PREVIEW_SWAPS_A as SWAPS, PREVIEW_TICK_A, PREVIEW_WHITELIST_A as WL } from "./previewFixture.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const near = (a: number | null | undefined, b: number, tol: number) => a != null && Math.abs(a - b) <= tol;

const WETH = "0x0Bd7D28D2D4a1DCaE53A2e6a0a8A8C2b1d4E0d3f";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const V1: LaunchRow = { ...A, version: 1, pool_id: null, pair_currency: null, pool_address: "0x1111111111111111111111111111111111111111", position_id: "7" };
const usdgRow: LaunchRow = { ...A, pair_currency: USDG, pair_symbol: "USDG", pair_decimals: 6, token_is_currency0: true, range_tick_lower: -276400, range_tick_upper: -115600, oracle_mean_tick: -196000 };

// --- Row shape and market cap ------------------------------------------------------------------------------------
check("the fixture row is a complete V2 row", isCompleteV2Row(A));
check("a V1 row is not", !isCompleteV2Row(V1));
check("a V2 row missing its range is not", !isCompleteV2Row({ ...A, range_tick_upper: null }));
check("native ETH is the zero address", isNativePair(A.pair_currency) && !isNativePair(USDG) && !isNativePair(null));
check("start edge: upper tick when the token is currency1", startEdgeTick(A) === 206800);
check("start edge: lower tick when the token is currency0", startEdgeTick(usdgRow) === -276400);
check("launch A started at about 1.045 ETH", near(startMarketCapEth(A, WETH), 1.0453, 0.0005), String(startMarketCapEth(A, WETH)));
check("a V1 row has no V2 start market cap", startMarketCapEth(V1, WETH) === null);
{
  // Live launches on 2026-12-16: the total the indexer had collected, and the pool tick it was reached at.
  const ethRow: LaunchRow = { ...A, token_is_currency0: false, range_tick_lower: 46000, range_tick_upper: 206800 };
  for (const [name, collected, tick] of [["POLE", 3.0740627589344722, 179375], ["Hood", 9.057301131216946, 161433]] as const) {
    const got = graduationMarketCapEth(ethRow, collected, WETH), want = marketCapEthAtTick(tick, ethRow, 1);
    check(`${name}: the market cap at what its pool collected is its market cap`, near(got, want, want * 2e-4), `${got} vs ${want}`);
  }
  const eth = graduationMarketCapEth(ethRow, 4.2, WETH);
  check("4.2 ETH collected is about a 26.3 ETH market cap", near(eth, 26.3, 0.05), String(eth));
  const mirrored: LaunchRow = { ...ethRow, token_is_currency0: true, range_tick_lower: -206800, range_tick_upper: -46000 };
  check("the same whichever side the token is on", near(graduationMarketCapEth(mirrored, 4.2, WETH), eth as number, 1e-6));
  const usdg: LaunchRow = { ...ethRow, pair_currency: USDG, pair_decimals: 6, range_tick_lower: 244400, range_tick_upper: 405200, oracle_mean_tick: -198513 };
  const viaUsdg = graduationMarketCapEth(usdg, 4.2, "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73");
  check("a USDG pair lands near the same ETH market cap", near(viaUsdg, eth as number, 0.5), String(viaUsdg));
  check("no line for a V1 row, or past the end of the range", graduationMarketCapEth(V1, 4.2, WETH) === null && graduationMarketCapEth(ethRow, 1e6, WETH) === null);
}
{
  const mcap = marketCapEthAtTick(PREVIEW_TICK_A, A, 1);
  // 1.0001^-205103 * 1e9; the price rose as the tick fell from 206800.
  check("market cap at the fixture's last tick", near(mcap, Math.pow(1.0001, -205103) * 1e9, 1e-9) && mcap > 1.0453, String(mcap));
  check("bonding progress at the fixture's last tick is (206800 - 205103) / 160800", near(bondingPercent(PREVIEW_TICK_A, 46000, 206800, false), (1697 / 160800) * 100, 1e-9));
}

// --- Graduation progress: the bar is ETH value collected over 4.2 ETH, not the tick range ------------------------
{
  const g = (eth: number | string | null | undefined, graduated = false) => v2GraduationProgress({ graduated, eth_collected_running: eth });
  const store = readFileSync(new URL("../../../indexer/src/v2/store.ts", import.meta.url), "utf8");
  const indexerThreshold = Number(store.match(/export const GRADUATION_ETH_THRESHOLD = ([0-9.]+);/)?.[1]);
  check("the threshold is the indexer's (4.2 ETH), the one it sets graduated with", V2_GRADUATION_ETH === 4.2 && indexerThreshold === V2_GRADUATION_ETH, String(indexerThreshold));
  const elysium = Number(store.match(/GRADUATION_NATIVE_BY_CHAIN[^=]*= \{[^}]*99901: ([0-9.]+)/)?.[1]);
  check("Elysium's threshold is the same on the site and in the indexer (118 HYPE)", graduationThreshold("elysium") === 118 && elysium === 118, String(elysium));
  check("nothing collected: 0%", g(0).percent === 0 && g(0).ethValue === 0 && !g(0).graduated);
  check("2.1 ETH of value: 50%", near(g(2.1).percent, 50, 1e-9));
  check("4.2 ETH of value: 100% (the bar is full exactly at graduation, not at ~20%)", near(g(4.2).percent, 100, 1e-9));
  check("above the threshold it is capped at 100", g(6).percent === 100);
  check("a net-negative running total (rounding of a valued pair after sells) shows 0, not a negative bar", g(-0.3).percent === 0);
  check("graduated is 100 and graduated, whatever the running total (sticky, as V1)", g(1, true).percent === 100 && g(1, true).graduated && g(null, true).percent === 100);
  check("PostgREST's numeric as a string is read", near(g("1.05").percent, 25, 1e-9) && g("1.05").ethValue === 1.05);
  check("an unknown running total (not selected, null, garbage) is unknown, not 0", g(undefined).percent === null && g(null).percent === null && g("").percent === null && g("abc").ethValue === null);
  // The preview fixture's figure is what the indexer would hold after its swaps: the pool's ETH change, summed.
  const poolEth = SWAPS.reduce((t, x) => t - BigInt(x.amount0), 0n);
  check("the preview fixture's eth_collected_running is its swaps' net ETH into the pool", near(Number(A.eth_collected_running), Number(poolEth) / 1e18, 1e-15));
  const pa = v2GraduationProgress(A);
  // The tick-range figure for the same moment: a different measure, kept only as a labelled secondary number.
  const range = bondingPercent(PREVIEW_TICK_A, 46000, 206800, false);
  check("for the fixture the bar (pool value / 4.2) and the range position are different figures", near(pa.percent, (0.09255408632058869 / 4.2) * 100, 1e-9) && Math.abs((pa.percent as number) - range) > 0.5, `${pa.percent} vs ${range}`);
}

// --- Which market cap the page shows --------------------------------------------------------------------------------
{
  const pool = resolveMarketCapEth({ row: A, tick: PREVIEW_TICK_A, candleClose: 99, refEthPerPair: 5 });
  check("an ETH pair uses the live pool tick, ignoring candles", pool.source === "pool" && near(pool.marketCapEth, marketCapEthAtTick(PREVIEW_TICK_A, A, 1), 1e-12));
  check("an ETH pair with no pool state has no market cap", resolveMarketCapEth({ row: A, tick: undefined, candleClose: 2, refEthPerPair: undefined }).marketCapEth === null);
  const candle = resolveMarketCapEth({ row: usdgRow, tick: -200000, candleClose: 1.2, refEthPerPair: 0.0004 });
  check("a USDG pair prefers the latest candle close", candle.source === "candle" && candle.marketCapEth === 1.2);
  const ref = resolveMarketCapEth({ row: usdgRow, tick: -200000, candleClose: undefined, refEthPerPair: 0.0004 });
  check("a USDG pair with no candle converts the live tick with the reference pool", ref.source === "reference-pool" && near(ref.marketCapEth, marketCapEthAtTick(-200000, usdgRow, 0.0004), 1e-12));
  check("a zero candle is not a price", resolveMarketCapEth({ row: usdgRow, tick: -200000, candleClose: 0, refEthPerPair: 0.0004 }).source === "reference-pool");
  check("nothing known, nothing shown", resolveMarketCapEth({ row: usdgRow, tick: undefined, candleClose: undefined, refEthPerPair: 0.0004 }).marketCapEth === null);
}

// --- Fee preview --------------------------------------------------------------------------------------------------
{
  const buy = tradeFeePreview("buy", 10n ** 16n, undefined, 100);
  check("a 0.01 ETH buy at 1% tax: 0.0002 fee split 0.00005 / 0.00005 / 0.0001", !!buy && buy.platform === 5n * 10n ** 13n && buy.base === 5n * 10n ** 13n && buy.tax === 10n ** 14n && buy.net === 98n * 10n ** 14n && buy.totalBps === 200);
  // The fixture's sell: the pool paid out 0.025045913679411318 ETH gross, the hook took 0.000500918273588226.
  const sell = tradeFeePreview("sell", 1n, 24544995405823092n, 100);
  check("a sell's gross is rebuilt from the quoted net exactly (fixture sell)", !!sell && sell.gross === 25045913679411318n && sell.platform === 125229568397056n && sell.tax === 250459136794114n, String(sell?.gross));
  let ok = true;
  let seed = 7;
  for (let i = 0; i < 500; i++) {
    seed = (seed * 48271) % 2147483647;
    const gross = BigInt(seed) * 1_000_003n + BigInt(i);
    const tax = (seed % 31) * 10;
    const net = feeBreakdown(gross, tax).net;
    const back = tradeFeePreview("sell", 1n, net, tax);
    if (!back || feeBreakdown(back.gross, tax).net !== net || back.gross > gross) ok = false;
  }
  check("500 random sells: the rebuilt gross nets exactly the quote and is never above the true gross", ok);
  check("no preview without an amount or a quote", tradeFeePreview("buy", 0n, undefined, 0) === null && tradeFeePreview("sell", 5n, undefined, 0) === null);
}

// --- Trades from V4 swap rows ----------------------------------------------------------------------------------------
{
  const first = mapV2Swap(SWAPS[0], false, 18)!;
  check("the first buy: a buy of 9,288,285 tokens for 0.01 ETH (fee included)", first.type === "buy" && near(first.tokenAmount, 9288285.20109, 1e-4) && near(first.pairAmount, 0.01, 1e-15) && near(first.ethAmount, 0.01, 1e-15) && first.snipeTaxTokens === 0);
  const sniped = mapV2Swap(SWAPS[2], false, 18)!;
  check("a sniped buy receives the output less the snipe tax", near(sniped.tokenAmount, 8951155.0797032463 - 5907762.3526041426, 1e-3) && near(sniped.snipeTaxTokens, 5907762.3526, 1e-3), String(sniped.tokenAmount));
  const sell = mapV2Swap(SWAPS[4], false, 18)!;
  check("a sell: tokens paid, ETH received after the fee", sell.type === "sell" && near(sell.tokenAmount, 21207263.684397, 1e-3) && near(sell.pairAmount, 0.024544995405823092, 1e-15) && near(sell.ethAmount, 0.024544995405823092, 1e-15));
  check("a buy-back (no wallet) is not a trade", mapV2Swap({ ...SWAPS[0], wallet: null }, false, 18) === null);
  check("an unpriced swap keeps its pair amount and has no ETH value", (() => { const t = mapV2Swap({ ...SWAPS[3], volume_eth: null }, false, 18)!; return t.ethAmount === null && near(t.pairAmount, 0.05, 1e-15); })());
  // A USDG pair with the token as currency0: the token delta is amount0, the pair (6 decimals) amount1.
  const usdgBuy: V2SwapDbRow = { wallet: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", amount0: "4000000000000000000000000", amount1: "-98500000", tx_hash: "0x01", timestamp: A.timestamp, block_number: "1", log_index: 0, fee_platform: "500000", fee_base: "500000", fee_tax: "500000", snipe_tax_tokens: null, volume_eth: 0.04 };
  const u = mapV2Swap(usdgBuy, true, 6)!;
  check("a USDG buy with the token as currency0: 100 USDG paid, 4,000,000 tokens, ETH value from volume_eth", u.type === "buy" && near(u.pairAmount, 100, 1e-9) && near(u.tokenAmount, 4_000_000, 1e-6) && near(u.ethAmount, 0.04, 1e-12));
  const usdgSell = mapV2Swap({ ...usdgBuy, amount0: "-4000000000000000000000000", amount1: "100000000", fee_platform: "500000", fee_base: "500000", fee_tax: "500000", volume_eth: 0.04 }, true, 6)!;
  check("a USDG sell receives the gross less the fee, ETH scaled to what was received", usdgSell.type === "sell" && near(usdgSell.pairAmount, 98.5, 1e-9) && near(usdgSell.ethAmount, 0.04 * 0.985, 1e-12));
}

// --- Safety summary -----------------------------------------------------------------------------------------------
{
  const s = summarizeSafety(A, WL, SWAPS, new Date("2026-10-08T23:10:00Z").getTime());
  const w1 = s.whitelist.find((w) => w.wallet === WL[0])!;
  const w2 = s.whitelist.find((w) => w.wallet === WL[1])!;
  check("both whitelisted wallets are listed", s.whitelist.length === 2);
  check("the whitelisted wallet's buy in second 1 counts, its buy 19 s later does not", w1.buys === 1 && near(w1.tokens, 9117383.2265, 1e-3) && near(w1.pairPaid, 0.01, 1e-15), JSON.stringify(w1));
  check("a whitelisted wallet that bought nothing shows zero", w2.buys === 0 && w2.tokens === 0);
  check("the first buy: 0.01 ETH for 9,288,285 tokens = 0.929% of supply", !!s.firstBuy && near(s.firstBuy.pairAmount, 0.01, 1e-15) && near(s.firstBuy.percentOfSupply, 0.92882852, 1e-6));
  check("total snipe tax is the one sniped buy's", s.snipeTaxedBuys === 1 && near(s.snipeTaxTokens, 5907762.3526, 1e-3) && near(s.snipeTaxPercentOfSupply, 0.59077624, 1e-6));
  check("tax and destinations come from the row", s.creatorTaxBps === 100 && s.baseDest === 0 && s.taxDest === 1);
  check("stealth is active before stealth_until", !!s.stealth && s.stealth.active);
  check("stealth is over after it", summarizeSafety(A, WL, SWAPS, new Date("2026-10-08T23:20:00Z").getTime()).stealth?.active === false);
  check("no stealth when stealth_until equals the launch time", summarizeSafety({ ...A, stealth_until: A.timestamp }, WL, SWAPS, 0).stealth === null);
  const withCreator = summarizeSafety(A, [...WL, A.creator], SWAPS, 0);
  check("a whitelisted creator's first buy is not counted twice", withCreator.whitelist.find((w) => w.wallet === A.creator)?.buys === 0);
  check("whitelist matching ignores address case", summarizeSafety(A, [WL[0].toLowerCase()], SWAPS, 0).whitelist[0].buys === 1);
  check("no first buy when the amount is 0", summarizeSafety({ ...A, first_buy_amount: "0", first_buy_tokens_out: "0" }, [], [], 0).firstBuy === null);
}

// --- Snipe window -------------------------------------------------------------------------------------------------
{
  const t0 = new Date(A.timestamp).getTime();
  const at = (ms: number) => snipeWindowAt(A.timestamp, t0 + ms);
  check("launch second: 99%, 3 s left", at(500)?.bps === 9900 && at(500)?.secondsLeft === 3);
  check("second 1: 66%, 2 s left", at(1200)?.bps === 6600 && at(1200)?.secondsLeft === 2);
  check("second 2: 33%, 1 s left", at(2900)?.bps === 3300 && at(2900)?.secondsLeft === 1);
  check("from second 3: no window", at(3000) === null && at(60_000) === null);
  check("a clock behind the chain reads as the launch second", at(-2000)?.bps === 9900);
}

// --- Snipe tax and the slippage floor (fix round 1) -----------------------------------------------------------------
{
  const launchSec = Math.floor(new Date(A.timestamp).getTime() / 1000);
  check("block-time step: same second as launch is 99%", snipeBpsAtBlock(A.timestamp, launchSec) === 9900);
  check("block-time step: one second later is 66%", snipeBpsAtBlock(A.timestamp, launchSec + 1) === 6600);
  check("block-time step: two seconds later is 33%", snipeBpsAtBlock(A.timestamp, launchSec + 2) === 3300);
  check("block-time step: three seconds later is 0", snipeBpsAtBlock(A.timestamp, launchSec + 3) === 0);
  check("block-time step: a block before the launch time reads as the launch second", snipeBpsAtBlock(A.timestamp, launchSec - 1) === 9900);
  check("elapsed 0 / 0.999 / 1 / 2 / 3 -> 9900 / 9900 / 6600 / 3300 / 0",
    snipeBpsAt(0) === 9900 && snipeBpsAt(0.999) === 9900 && snipeBpsAt(1) === 6600 && snipeBpsAt(2) === 3300 && snipeBpsAt(3) === 0);

  // The hook: tax = floor(out * bps / 1e4), received = out - tax.
  const taxed = (out: bigint, bps: number) => out - (out * BigInt(bps)) / 10_000n;
  check("untaxed output with no tax is the quote", untaxedOutput(123n, 0) === 123n);
  const sniped = 8951155079703246306387669n; // the fixture's sniped buy, 66% in second 1
  const q = taxed(sniped, 6600);
  check("the fixture's sniped buy: received = gross - snipe tax", q === sniped - 5907762352604142562215861n, String(q));
  const back = untaxedOutput(q, 6600);
  check("untaxed output of the fixture's quote is at most the true output and taxes back to the quote", back <= sniped && taxed(back, 6600) === q && sniped - back < 4n, String(sniped - back));
  let ok = true;
  let seed = 11;
  for (let i = 0; i < 600; i++) {
    seed = (seed * 48271) % 2147483647;
    const out = BigInt(seed) * 7_919n + BigInt(i);
    for (const bps of [9900, 6600, 3300]) {
      const quoted = taxed(out, bps);
      const u = untaxedOutput(quoted, bps);
      // Never above the true output, taxes back to exactly the quote, and is the smallest such output.
      if (u > out || taxed(u, bps) !== quoted || (u > 0n && taxed(u - 1n, bps) >= quoted)) ok = false;
    }
  }
  check("1,800 random outputs at 99/66/33%: the untaxed output is the smallest that taxes to the quote, never above the truth", ok);
  check("at 99% a quote of 1 unit maps back to 1 (the smallest output that leaves 1)", untaxedOutput(1n, 9900) === 1n);

  const quoted = 1_000_000n; // a taxed quote at 99%
  const untaxed = untaxedOutput(quoted, 9900);
  const base = { side: "buy" as const, quoted, quoteSnipeBps: 9900, slippageBps: 500 };
  const def = snipeAwareMinOut({ ...base, whitelisted: false, buyAnyway: false });
  check("default (not whitelisted, no toggle): the floor is 95% of the untaxed output, so a taxed fill reverts", def.floorOn === "untaxed" && def.minOut === (untaxed * 9500n) / 10_000n && def.minOut > quoted);
  const anyway = snipeAwareMinOut({ ...base, whitelisted: false, buyAnyway: true });
  check("buy anyway: the floor is on the taxed quote", anyway.floorOn === "taxed" && anyway.minOut === 950_000n);
  const wl = snipeAwareMinOut({ ...base, whitelisted: true, buyAnyway: false });
  check("whitelisted: expected output is the untaxed output, normal slippage on it", wl.floorOn === "untaxed" && wl.expectedOut === untaxed && wl.minOut === (untaxed * 9500n) / 10_000n);
  check("whitelisted ignores a stray buy-anyway", snipeAwareMinOut({ ...base, whitelisted: true, buyAnyway: true }).expectedOut === untaxed);
  check("outside the window: plain slippage on the quote", snipeAwareMinOut({ ...base, quoteSnipeBps: 0, whitelisted: false, buyAnyway: false }).minOut === 950_000n);
  check("a sell is never snipe-taxed", snipeAwareMinOut({ ...base, side: "sell", whitelisted: false, buyAnyway: false }).minOut === 950_000n);
  check("the toggle is off by default", effectiveBuyAnyway(false, 9900, false) === false);
  check("the toggle applies only inside the window and for a non-whitelisted wallet",
    effectiveBuyAnyway(true, 6600, false) === true && effectiveBuyAnyway(true, 0, false) === false && effectiveBuyAnyway(true, 9900, true) === false);
}

{
  // Home list: bonding % and graduating/graduated for a V2 row, from the graduation progress; 2 ETH is V1's "graduating" line.
  const L = (graduated: boolean, eth: number | string | null | undefined) => v2ListBonding({ graduated, eth_collected_running: eth }, 2);
  const half = L(false, 2.1);
  check("list: 2.1 ETH of 4.2 is 50 % and graduating", Math.abs(half.bondingPct - 50) < 1e-9 && half.graduating && !half.graduated);
  check("list: exactly 2 ETH is graduating (>=, as V1)", L(false, 2).graduating && !L(false, 1.999).graduating);
  check("list: a string total (numeric column as text) is read", Math.abs(L(false, "4.2").bondingPct - 100) < 1e-9);
  check("list: over the threshold is clamped to 100", L(false, 9).bondingPct === 100);
  const grad = L(true, 0.5);
  check("list: graduated is 100 % and not 'graduating'", grad.bondingPct === 100 && grad.graduated && !grad.graduating);
  const unknown = L(false, null);
  check("list: unknown total is 0 %, not graduating", unknown.bondingPct === 0 && !unknown.graduating && !unknown.graduated);
  check("list: missing total is 0 %", L(false, undefined).bondingPct === 0);
  check("list: a young low-collected launch is neither", L(false, 0.3).bondingPct > 0 && !L(false, 0.3).graduating);

  // Token page refresh: only a V2 row that has not graduated polls.
  check("refetch: a live V2 row polls", v2TokenRefetchInterval({ version: 2, graduated: false }) === V2_TOKEN_REFETCH_MS && V2_TOKEN_REFETCH_MS <= 15_000);
  check("refetch: a graduated V2 row stops", v2TokenRefetchInterval({ version: 2, graduated: true }) === false);
  check("refetch: a V1 row never polls", v2TokenRefetchInterval({ version: 1, graduated: false }) === false && v2TokenRefetchInterval({ graduated: false }) === false);
  check("refetch: no row yet does not poll", v2TokenRefetchInterval(undefined) === false && v2TokenRefetchInterval(null) === false);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll V2 token page checks passed.");
