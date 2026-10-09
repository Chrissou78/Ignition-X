import { readFileSync } from "node:fs";
import { poolIdOf, poolKeyFor, pairPerTokenFromTick, bondingPercent, snipeBpsAt, feeBreakdown, TOTAL_SUPPLY } from "./math.js";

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
  check(`poolIdOf(poolKeyFor(row)) equals the pool id (launch ${l.label})`, poolIdOf(key) === l.poolId);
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

console.log(failures === 0 ? "\nAll V2 math checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
