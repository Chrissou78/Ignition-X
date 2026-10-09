import { readFileSync } from "node:fs";
import {
  poolIdOf, poolKeyFor, checkedPoolKey, pairPerTokenFromTick, bondingPercent, snipeBpsAt, feeBreakdown, TOTAL_SUPPLY,
  zeroForOneFor, ethPerPairFromMeanTick, startMarketCap, slippageMinOut, assertSwapParams, permit2NeedsApproval,
} from "./math.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

type Hex = `0x${string}`;

// Real pool ids and keys from the fork run (indexer/src/v2/fixtures/fork-scenario.json): launch A is an ETH
// pair, B a USDG pair, C a cbBTC pair, all on the fixture's hook with tick spacing 200.
const fixture = JSON.parse(readFileSync(new URL("../../../indexer/src/v2/fixtures/fork-scenario.json", import.meta.url), "utf8"));
const hook = fixture.contracts.hook as Hex;
for (const l of fixture.launches as { label: string; poolId: string; token: Hex; pair: Hex }[]) {
  const [c0, c1] = l.token.toLowerCase() < l.pair.toLowerCase() ? [l.token, l.pair] : [l.pair, l.token];
  check(`poolIdOf matches the fork pool id (launch ${l.label})`, poolIdOf({ currency0: c0, currency1: c1, fee: 0, tickSpacing: 200, hooks: hook }) === l.poolId);

  const row = { token_address: l.token, pair_currency: l.pair, tick_spacing: 200 } as Parameters<typeof poolKeyFor>[0];
  const key = poolKeyFor(row, { hook });
  check(`poolKeyFor sorts the currencies and uses fee 0 (launch ${l.label})`, key.currency0 === c0 && key.currency1 === c1 && key.fee === 0 && key.tickSpacing === 200 && key.hooks === hook);

  // Every write builds its key through checkedPoolKey: only a key that hashes to the row's pool id is returned.
  const full = { ...row, symbol: `FX${l.label}`, pool_id: l.poolId } as Parameters<typeof checkedPoolKey>[0];
  const ok = checkedPoolKey(full, { hook });
  check(`checkedPoolKey accepts the key that hashes to the pool id (launch ${l.label})`, ok.error === null && ok.key !== undefined && poolIdOf(ok.key) === l.poolId);
  check(`checkedPoolKey: the pool id's case does not matter (launch ${l.label})`, checkedPoolKey({ ...full, pool_id: l.poolId.toUpperCase().replace("0X", "0x") }, { hook }).error === null);
  const wrongSpacing = checkedPoolKey({ ...full, tick_spacing: 60 }, { hook });
  check(`checkedPoolKey refuses a wrong tick spacing with a message naming it (launch ${l.label})`,
    wrongSpacing.key === undefined && /does not match its pool id/.test(wrongSpacing.error ?? "") && /tick spacing 60/.test(wrongSpacing.error ?? ""), wrongSpacing.error ?? "");
  check(`poolIdOf(poolKeyFor(row)) equals the pool id (launch ${l.label})`, poolIdOf(key) === l.poolId);

  check(`checkedPoolKey refuses another hook (launch ${l.label})`, checkedPoolKey(full, { hook: "0x2201b9402093d631A4bD5178204571616b0DaACC" }).key === undefined);
}
{
  const l = fixture.launches[0] as { token: Hex; pair: Hex; poolId: Hex };
  const base = { token_address: l.token, pair_currency: l.pair, tick_spacing: 200, symbol: "FX" } as Parameters<typeof checkedPoolKey>[0];
  check("checkedPoolKey refuses a row with no pool id", checkedPoolKey({ ...base, pool_id: null }, { hook }).key === undefined);
  let threw = false;
  let v1: ReturnType<typeof checkedPoolKey> | undefined;
  try { v1 = checkedPoolKey({ ...base, pair_currency: null, pool_id: l.poolId }, { hook }); } catch { threw = true; }
  check("checkedPoolKey never throws (a hook calls it while rendering): a V1-shaped row is an error result", !threw && v1?.key === undefined && /needs a V2 launch row/.test(v1?.error ?? ""));
}

// The rehearsal's ETH launch starts at tick 206800 with the token as currency1: 1.0001^206800 tokens per ETH,
// so the whole 1e9 supply is worth about 1.0453 ETH fully diluted.
const startPrice = pairPerTokenFromTick(206800, false, 18);
const fdv = startPrice * TOTAL_SUPPLY;
check("start price of an ETH launch is about 1.0453 ETH fully diluted", Math.abs(fdv - 1.0453) < 0.0005, String(fdv));
// Same tick as seen from the other side of the pair: currency0 token gets the reciprocal.
check("orientation flips the price", Math.abs(pairPerTokenFromTick(206800, true, 18) * startPrice - 1) < 1e-9);
// A 6-decimals pair token scales the human price by 10^(18-6).
check("pair decimals scale the price", Math.abs(pairPerTokenFromTick(1000, true, 6) / pairPerTokenFromTick(1000, true, 18) - 1e12) < 1);

// Bonding progress runs from the start edge (cheapest token) to the far edge. Token as currency1 starts at
// the upper tick; token as currency0 starts at the lower tick.
check("currency1 token: 0 at the upper edge", bondingPercent(206800, 46000, 206800, false) === 0);
check("currency1 token: 50 in the middle", bondingPercent(126400, 46000, 206800, false) === 50);
check("currency1 token: 100 at the lower edge", bondingPercent(46000, 46000, 206800, false) === 100);
check("currency0 token: 0 at the lower edge", bondingPercent(-206800, -206800, -46000, true) === 0);
check("currency0 token: 50 in the middle", bondingPercent(-126400, -206800, -46000, true) === 50);
check("currency0 token: 100 at the upper edge", bondingPercent(-46000, -206800, -46000, true) === 100);
check("clamped below 0 and above 100", bondingPercent(300000, 46000, 206800, false) === 0 && bondingPercent(0, 46000, 206800, false) === 100);
check("a degenerate range is 0", bondingPercent(5, 10, 10, true) === 0);

check("snipe 0s is 9900", snipeBpsAt(0) === 9900);
check("snipe 0.9s is 9900", snipeBpsAt(0.9) === 9900);
check("snipe a clock before launch is 9900", snipeBpsAt(-3) === 9900);
check("snipe 1s is 6600", snipeBpsAt(1) === 6600);
check("snipe 2s is 3300", snipeBpsAt(2) === 3300);
check("snipe 3s is 0", snipeBpsAt(3) === 0);
check("snipe 10s is 0", snipeBpsAt(10) === 0);

const fb = feeBreakdown(10_000n, 100);
check("feeBreakdown(10000, 100 bps tax)", fb.platform === 50n && fb.base === 50n && fb.tax === 100n && fb.net === 9800n, JSON.stringify(fb, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
const noTax = feeBreakdown(10_000n, 0);
check("feeBreakdown with no tax splits the 1% evenly", noTax.platform === 50n && noTax.base === 50n && noTax.tax === 0n && noTax.net === 9900n);
// An odd fee leaves one wei, and it lands in the tax bucket (the remainder), as in IgnitionXFeeMath.split.
const odd = feeBreakdown(101n, 0);
check("odd fee: the spare wei goes to the tax bucket", odd.platform + odd.base + odd.tax === 1n && odd.tax === 1n);
check("fee is floored on exact-in", feeBreakdown(99n, 0).net === 99n && feeBreakdown(199n, 0).platform + feeBreakdown(199n, 0).base + feeBreakdown(199n, 0).tax === 1n);

// Property: the parts always sum to the fee, which is floor(gross * total / 1e4), and net = gross - fee.
let seed = 123456789;
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
let sumsOk = true;
let detail = "";
for (let i = 0; i < 1000; i++) {
  const gross = BigInt(Math.floor(rnd() * 2 ** 40)) * BigInt(Math.floor(rnd() * 2 ** 40)) + BigInt(Math.floor(rnd() * 1000));
  const tax = Math.floor(rnd() * 301);
  const r = feeBreakdown(gross, tax);
  const fee = (gross * BigInt(100 + tax)) / 10_000n;
  if (r.platform + r.base + r.tax !== fee || r.net !== gross - fee || r.tax < 0n) {
    sumsOk = false;
    detail = `gross ${gross} tax ${tax}`;
    break;
  }
}
check("1000 random inputs: platform + base + tax = fee and net = gross - fee", sumsOk, detail);

// --- Start market cap in ETH, from previewRange and the reference pool's mean tick ----------------------------
// The rehearsal's facts (v2/scripts/pairs.ts: every pair's launch starts at about 1.045 ETH fully diluted,
// within one tick spacing, 2%): ETH range start tick 206800; USDG range [243800, 404600] with meanTick
// -197821; cbBTC range [311000, 471800] with meanTick -265014. WETH sorts below both USDG and cbBTC, so the
// pair is the oracle pool's token1 and the ETH-per-pair exponent is -meanTick.
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const pairs = fixture.pairs as Record<string, { symbol: string; decimals: number }>;
const addrOf = (symbol: string) => Object.keys(pairs).find((a) => pairs[a].symbol === symbol) as Hex;
const rehearsal = [
  { symbol: "ETH", tickUpper: 206800, meanTick: 0 },
  { symbol: "USDG", tickUpper: 404600, meanTick: -197821 },
  { symbol: "cbBTC", tickUpper: 471800, meanTick: -265014 },
];
for (const r of rehearsal) {
  const a = addrOf(r.symbol);
  const cap = startMarketCap(r, a, WETH, pairs[a].decimals);
  check(`${r.symbol} launch starts at about 1.045 ETH fully diluted`, Math.abs(cap.eth - 1.045) < 0.03, String(cap.eth));
}
check("ETH is its own unit: 1 ETH per pair unit", ethPerPairFromMeanTick(0, addrOf("ETH"), WETH, 18) === 1);
const ethCap = startMarketCap(rehearsal[0], addrOf("ETH"), WETH, 18);
check("the ETH pair's cap in pair units equals its ETH value", ethCap.pair === ethCap.eth);
// A pair that sorts below WETH is the oracle's token0: the tick is raw WETH per raw pair, no inversion.
const lowPair = "0x0000000000000000000000000000000000000001";
check("pair as token0 uses +meanTick", Math.abs(ethPerPairFromMeanTick(1000, lowPair, WETH, 18) / Math.pow(1.0001, 1000) - 1) < 1e-12);
check("pair as token1 uses -meanTick", Math.abs(ethPerPairFromMeanTick(1000, addrOf("USDG"), WETH, 18) / Math.pow(1.0001, -1000) - 1) < 1e-12);
const usdgEth = ethPerPairFromMeanTick(-197821, addrOf("USDG"), WETH, 6);
check("USDG is about 1/2560 ETH at the rehearsal's mean tick", Math.abs(1 / usdgEth - 2560) < 50, String(1 / usdgEth));
// The mirrored range of a token that sorts before its pair (cbBTC in the fork run) starts at -tickUpper with
// the token as currency0, and prices the same.
const cbBtc = fixture.launches.find((l: { pair: string }) => l.pair === addrOf("cbBTC"));
check("fork launch C's token sorts before cbBTC (currency0)", cbBtc.token.toLowerCase() < cbBtc.pair.toLowerCase());
check("a mirrored range prices the same as the currency1 one", Math.abs(pairPerTokenFromTick(-471800, true, 8) / pairPerTokenFromTick(471800, false, 8) - 1) < 1e-9);

// --- zeroForOneFor: side x orientation -------------------------------------------------------------------------
const tok = "0x24668f1f78ee4500834e4AFFe2767F2376356b4F" as Hex;
const eth = "0x0000000000000000000000000000000000000000" as Hex;
const tokenIsC1 = { currency0: eth, currency1: tok, fee: 0, tickSpacing: 200, hooks: hook };
const tokenIsC0 = { currency0: tok, currency1: eth, fee: 0, tickSpacing: 200, hooks: hook };
check("buy, token is currency1: pair in is currency0 -> true", zeroForOneFor(tokenIsC1, tok, "buy") === true);
check("sell, token is currency1: token in is currency1 -> false", zeroForOneFor(tokenIsC1, tok, "sell") === false);
check("buy, token is currency0: pair in is currency1 -> false", zeroForOneFor(tokenIsC0, tok, "buy") === false);
check("sell, token is currency0: token in is currency0 -> true", zeroForOneFor(tokenIsC0, tok, "sell") === true);
check("zeroForOneFor ignores address case", zeroForOneFor(tokenIsC1, tok.toLowerCase(), "buy") === true);

// --- slippage floor ----------------------------------------------------------------------------------------------
check("5% slippage", slippageMinOut(1000n, 500) === 950n);
check("0 slippage is the quote", slippageMinOut(1000n, 0) === 1000n);
check("slippage over 100% clamps to 0", slippageMinOut(1000n, 20_000) === 0n);
check("negative slippage clamps to the quote", slippageMinOut(1000n, -500) === 1000n);
check("NaN slippage is treated as none", slippageMinOut(1000n, Number.NaN) === 1000n);
check("fractional bps floors", slippageMinOut(10_000n, 99.9) === 9901n);

// --- swap guard and Permit2 --------------------------------------------------------------------------------------
const thrown = (f: () => void) => {
  try {
    f();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};
check("a zero minOut is refused with 'No quote yet.'", thrown(() => assertSwapParams({ amountIn: 1n, minOut: 0n })) === "No quote yet.");
check("a negative minOut is refused", thrown(() => assertSwapParams({ amountIn: 1n, minOut: -1n })) === "No quote yet.");
check("a zero amount is refused", thrown(() => assertSwapParams({ amountIn: 0n, minOut: 1n })) === "Enter an amount first.");
check("an amount over uint160 is refused", thrown(() => assertSwapParams({ amountIn: 1n << 160n, minOut: 1n })) === "Enter an amount first.");
check("a normal swap passes", thrown(() => assertSwapParams({ amountIn: 1n, minOut: 1n })) === null);
const NOW = 1_000_000;
const DEADLINE = 1200;
check("Permit2: enough and long-lived needs nothing", permit2NeedsApproval({ amount: 100n, expiration: NOW + DEADLINE }, 100n, NOW, DEADLINE) === false);
check("Permit2: short amount re-approves", permit2NeedsApproval({ amount: 99n, expiration: NOW + 10_000 }, 100n, NOW, DEADLINE) === true);
check("Permit2: expiring before the swap deadline re-approves", permit2NeedsApproval({ amount: 100n, expiration: NOW + DEADLINE - 1 }, 100n, NOW, DEADLINE) === true);
check("Permit2: an expired allowance re-approves", permit2NeedsApproval({ amount: 100n, expiration: 0 }, 100n, NOW, DEADLINE) === true);

// --- TOTAL_SUPPLY is the contracts' constant, not a copy that can drift ----------------------------------------
for (const f of ["LaunchToken.sol", "LaunchFactoryV2.sol"]) {
  const src = readFileSync(new URL(`../../../v2/contracts/${f}`, import.meta.url), "utf8");
  const m = src.match(/TOTAL_SUPPLY\s*=\s*([\d_]+)\s*ether/);
  check(`TOTAL_SUPPLY equals ${f}'s constant`, m !== null && Number(m[1].replace(/_/g, "")) === TOTAL_SUPPLY, m?.[0]);
}

console.log(failures === 0 ? "\nAll V2 math checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
