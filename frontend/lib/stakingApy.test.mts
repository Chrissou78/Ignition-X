// Run: npx tsx lib/stakingApy.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { calculateApy } from "./stakingApy.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) < tol;

console.log("\nTHE GAP THIS CLOSES: nothing staked yet");
{
  // $100 of rewards reached the pool over 30 days, market cap $1,000,000,
  // and not a single token is staked. The staker rate is undefined, but the
  // pool rate is perfectly well defined and is what should be shown.
  const r = calculateApy({ rewardUsdOverWindow: 100, windowDays: 30, totalStakedUsd: 0, marketCapUsd: 1_000_000 });
  check("staker APY is null, not zero", r.stakerPct === null);
  check("pool APY is still produced", r.poolPct !== null);
  // 100 * (365/30) = 1216.67/yr on a 1,000,000 mcap = 0.1217%
  check("pool APY is rewards over market cap", near(r.poolPct!, 0.1217, 0.001), String(r.poolPct));
  check("staked share is 0%", r.stakedShareOfMcPct === 0);
}

console.log("\nBoth rates when there IS stake");
{
  const r = calculateApy({ rewardUsdOverWindow: 1000, windowDays: 30, totalStakedUsd: 50_000, marketCapUsd: 1_000_000 });
  const annual = 1000 * (365 / 30); // 12166.67
  check("annualised figure is exposed", near(r.annualisedRewardUsd, annual, 0.01), String(r.annualisedRewardUsd));
  check("staker APY over staked value", near(r.stakerPct!, (annual / 50_000) * 100, 0.01), String(r.stakerPct));
  check("pool APY over market cap", near(r.poolPct!, (annual / 1_000_000) * 100, 0.01), String(r.poolPct));
  check("staked share is 5% of mcap", near(r.stakedShareOfMcPct!, 5));
}

console.log("\nThe relationship the UI leans on: stakerApy ≈ poolApy / stakedShare");
{
  const r = calculateApy({ rewardUsdOverWindow: 500, windowDays: 10, totalStakedUsd: 100_000, marketCapUsd: 1_000_000 });
  const implied = r.poolPct! / (r.stakedShareOfMcPct! / 100);
  check("the identity holds", near(implied, r.stakerPct!, 0.01), `${implied} vs ${r.stakerPct}`);
}

console.log("\nPool APY does not move when staking does — staker APY does");
{
  const base = { rewardUsdOverWindow: 1000, windowDays: 30, marketCapUsd: 1_000_000 };
  const thin = calculateApy({ ...base, totalStakedUsd: 10_000 });
  const thick = calculateApy({ ...base, totalStakedUsd: 500_000 });
  check("pool APY is identical either way", thin.poolPct === thick.poolPct);
  check("staker APY collapses as more stake arrives", thin.stakerPct! > thick.stakerPct! * 10);
}

console.log("\nAnnualisation");
{
  const week = calculateApy({ rewardUsdOverWindow: 70, windowDays: 7, totalStakedUsd: 0, marketCapUsd: 365_000 });
  // 70 over 7 days = 10/day = 3650/yr on 365,000 mcap = 1%
  check("a 7-day window annualises correctly", near(week.poolPct!, 1, 0.001), String(week.poolPct));

  const year = calculateApy({ rewardUsdOverWindow: 3650, windowDays: 365, totalStakedUsd: 0, marketCapUsd: 365_000 });
  check("a full year needs no scaling", near(year.poolPct!, 1, 0.001), String(year.poolPct));
}

console.log("\nDegenerate input yields nulls rather than nonsense");
{
  const noMc = calculateApy({ rewardUsdOverWindow: 100, windowDays: 30, totalStakedUsd: 1000, marketCapUsd: 0 });
  check("no market cap means no pool APY", noMc.poolPct === null);
  check("staker APY still works without a market cap", noMc.stakerPct !== null);

  const noWindow = calculateApy({ rewardUsdOverWindow: 100, windowDays: 0, totalStakedUsd: 1000, marketCapUsd: 1000 });
  check("a zero window produces no rate at all", noWindow.poolPct === null && noWindow.stakerPct === null);

  const nothing = calculateApy({ rewardUsdOverWindow: 0, windowDays: 30, totalStakedUsd: 1000, marketCapUsd: 1_000_000 });
  check("zero rewards is a real 0%, not null", nothing.poolPct === 0 && nothing.stakerPct === 0);

  const negative = calculateApy({ rewardUsdOverWindow: -5, windowDays: 30, totalStakedUsd: 1000, marketCapUsd: 1000 });
  check("negative rewards are rejected", negative.poolPct === null);
}

console.log(failures === 0 ? "\nAll staking-APY checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
