// Run: cd frontend && npx tsx lib/v2/staking.test.mts
import { formatEther } from "viem";
import { burnPayableNow, distributeBlockReason, summarizeV2RewardEvents, usedNearlyAllGas, v2StakingApy, waitingFees, type RewardEventRow } from "./staking.js";
import { DEST } from "./createParams.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

const NOW = Date.parse("2026-10-10T00:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const ev = (amount: string | bigint, dest: number | null, days: number, decimals: number | null = 6): RewardEventRow => ({
  weth_amount: amount, reward_decimals: decimals, dest, timestamp: ago(days),
});

console.log("summarizeV2RewardEvents");
{
  // A USDG launch (6 decimals): 25 USDG and 5 USDG reached stakers, 100 USDG went to the creator's vault.
  const rows = [ev("25000000", 0, 10), ev("100000000", 1, 9), ev("5000000", 0, 2)];
  const h = summarizeV2RewardEvents(rows, 6, NOW)!;
  check("only dest 0 (stakers) counts: 30 USDG, not 130", near(h.total, 30), String(h.total));
  check("formatted with the pair's 6 decimals, not formatEther", h.total > 1 && formatEther(30000000n) !== "30");
  check("the window runs from the oldest staker event, ignoring the vault's", near(h.windowDays, 10), String(h.windowDays));
  check("event count is the staker events only", h.eventCount === 2);
}
{
  const h = summarizeV2RewardEvents([ev("1500000000000000000", 0, 3, 18)], 18, NOW)!;
  check("an 18-decimal pair (ETH) formats as ether", near(h.total, 1.5));
  // cbBTC has 8 decimals.
  const btc = summarizeV2RewardEvents([ev("250000", 0, 5, 8), ev("250000", 0, 4, 8)], 8, NOW)!;
  check("an 8-decimal pair (cbBTC) formats with 8 decimals", near(btc.total, 0.005), String(btc.total));
}
{
  const h = summarizeV2RewardEvents([ev("1000000", 0, 0.1)], 6, NOW)!;
  check("a launch under a day old reads as one day", h.windowDays === 1);
  const unordered = summarizeV2RewardEvents([ev("1", 0, 2), ev("1", 0, 8), ev("1", 0, 5)], 6, NOW)!;
  check("the oldest event is found whatever the row order", near(unordered.windowDays, 8));
  check("a row without reward_decimals uses the pair's", near(summarizeV2RewardEvents([ev("2000000", 0, 3, null)], 6, NOW)!.total, 2));
  check("no staker event -> null", summarizeV2RewardEvents([ev("1000000", 1, 3)], 6, NOW) === null && summarizeV2RewardEvents([], 6, NOW) === null);
  check("a V1-shaped row (dest null) is not counted as a V2 staker reward", summarizeV2RewardEvents([ev("1000000000000000000", null, 3, null)], 18, NOW) === null);
  // Raw amounts above 2^53 must not lose digits before the decimal conversion.
  const big = summarizeV2RewardEvents([ev("123456789012345678901234567890", 0, 2, 18), ev(123456789012345678901234567890n, 0, 2, 18)], 18, NOW)!;
  check("amounts are summed as integers (no float loss at 1e29 raw)", near(big.total, 2 * 123456789012.34567, 1e-12), String(big.total));
}

console.log("\nv2StakingApy");
{
  // 30 USDG over 10 days = 1,095 a year. 100M tokens staked at 0.00001 USDG = 1,000 USDG; supply 1B -> 10,000 USDG cap.
  const history = { total: 30, windowDays: 10, eventCount: 2 };
  const apy = v2StakingApy({ history, stakedTokens: 100_000_000, pairPerToken: 0.00001, supply: 1_000_000_000 });
  check("annualised reward is 1,095 pair units", near(apy.annualisedRewardValue, 1095));
  check("staker rate = 1,095 / 1,000 = 109.5%", apy.stakerPct !== null && near(apy.stakerPct, 109.5), String(apy.stakerPct));
  check("pool rate = 1,095 / 10,000 = 10.95%", apy.poolPct !== null && near(apy.poolPct, 10.95), String(apy.poolPct));
  check("staked share of market cap = 10%", apy.stakedShareOfMcPct !== null && near(apy.stakedShareOfMcPct, 10));
  const empty = v2StakingApy({ history, stakedTokens: 0, pairPerToken: 0.00001, supply: 1_000_000_000 });
  check("nothing staked -> no staker rate, the pool rate stays", empty.stakerPct === null && empty.poolPct !== null);
}

console.log("\nwaitingFees");
{
  // Launch A of the fork fixture: base share to Stakers, creator tax to the Creator.
  const row = { base_dest: DEST.Stakers, tax_dest: DEST.Creator };
  const w = waitingFees(row, { pending: [10n, 20n, 30n], owedBase: 100n, owedTax: 200n });
  check("hook ledgers are added to the destination each bucket pays", w.stakers === 110n && w.creator === 220n && w.burn === 30n && w.total === 360n);
  const both = waitingFees({ base_dest: DEST.Creator, tax_dest: DEST.Creator }, { pending: [0n, 0n, 0n], owedBase: 5n, owedTax: 7n });
  check("both shares to one destination add up there", both.creator === 12n && both.stakers === 0n && both.total === 12n);
  const burn = waitingFees({ base_dest: DEST.Burn, tax_dest: DEST.Stakers }, { pending: [1n, 2n, 3n], owedBase: 10n, owedTax: 20n });
  check("burn base share and stakers tax", burn.burn === 13n && burn.stakers === 21n && burn.creator === 2n);
  const defaults = waitingFees({}, { pending: [0n, 0n, 0n], owedBase: 4n, owedTax: 6n });
  check("missing dests use the defaults (base Stakers, tax Creator)", defaults.stakers === 4n && defaults.creator === 6n);
  const input: [bigint, bigint, bigint] = [1n, 2n, 3n];
  waitingFees(row, { pending: input, owedBase: 9n, owedTax: 9n });
  check("the chain's pending array is not modified", input[0] === 1n && input[1] === 2n && input[2] === 3n);
}

console.log("\nburnPayableNow");
{
  const launch = 1_000_000;
  check("nothing waiting -> nothing", burnPayableNow(0n, 500n, launch, launch + 100) === 0n);
  check("inside the 3 s snipe window -> nothing, however much is waiting", burnPayableNow(1000n, 500n, launch, launch) === 0n && burnPayableNow(1000n, 500n, launch, launch + 2) === 0n);
  check("from second 3 on the buy-back may run", burnPayableNow(100n, 500n, launch, launch + 3) === 100n);
  check("capped at the per-call maximum", burnPayableNow(1000n, 500n, launch, launch + 60) === 500n);
  check("a pool with no in-range liquidity (cap 0) pays nothing", burnPayableNow(1000n, 0n, launch, launch + 60) === 0n);
}

console.log("\ndistributeBlockReason");
{
  const w = (stakers: bigint, creator: bigint, burn: bigint) => ({ stakers, creator, burn, total: stakers + creator + burn });
  check("nothing waiting -> blocked with a reason", /Nothing is waiting/.test(distributeBlockReason(w(0n, 0n, 0n), 0n) ?? ""));
  check("only Burn waiting and nothing can be bought back now -> blocked, with the reason", /buy-back cannot spend any/.test(distributeBlockReason(w(0n, 0n, 900n), 0n) ?? ""));
  check("only Burn waiting and part can be bought back -> allowed", distributeBlockReason(w(0n, 0n, 900n), 400n) === null);
  check("Burn plus a Stakers share waiting -> allowed even when the buy-back cannot run (the other payout still moves)", distributeBlockReason(w(5n, 0n, 900n), 0n) === null && distributeBlockReason(w(0n, 5n, 900n), 0n) === null);
  check("buy-back capacity not known yet -> never blocks on it", distributeBlockReason(w(0n, 0n, 900n), undefined) === null);
  check("Stakers only -> allowed", distributeBlockReason(w(5n, 0n, 0n), 0n) === null);
}

console.log("\nusedNearlyAllGas");
{
  check("95% of the limit counts", usedNearlyAllGas(950_000n, 1_000_000n));
  check("all of the limit counts", usedNearlyAllGas(1_000_000n, 1_000_000n));
  check("94.9% does not", !usedNearlyAllGas(949_999n, 1_000_000n));
  check("a revert that used a fraction of the limit does not", !usedNearlyAllGas(120_000n, 1_000_000n));
  check("an unknown (zero) limit never counts", !usedNearlyAllGas(1n, 0n));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll V2 staking checks passed.");
