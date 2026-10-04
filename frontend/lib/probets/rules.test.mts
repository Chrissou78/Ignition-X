// Run: npx tsx lib/probets/rules.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { checkSkew, bettingClosesAt, MAX_OUTCOME_SHARE, BETTING_CLOSES_BEFORE_KICKOFF_MS } from "./rules.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;

console.log("\nA balanced market is fine");
{
  const s = checkSkew([
    { label: "Home", stakeUsd: 600 },
    { label: "Away", stakeUsd: 400 },
  ]);
  check("not skewed at 60/40", !s.skewed);
  check("reports the leading side", s.topLabel === "Home");
  check("reports its share", near(s.topShare!, 0.6));
  check("reports the pool", s.poolUsd === 1000);
}

console.log("\nThe limit is a limit, not a target");
{
  // Exactly at the line is allowed; the rule is "more than", so an 80/20
  // market is the thinnest counterpart that still stands.
  const at = checkSkew([
    { label: "Home", stakeUsd: 800 },
    { label: "Away", stakeUsd: 200 },
  ]);
  check(`exactly ${MAX_OUTCOME_SHARE * 100}% survives`, !at.skewed, String(at.topShare));

  const over = checkSkew([
    { label: "Home", stakeUsd: 801 },
    { label: "Away", stakeUsd: 199 },
  ]);
  check("a dollar over is voided", over.skewed, String(over.topShare));
}

console.log("\nThe cases the rule exists for");
{
  const oneSided = checkSkew([
    { label: "Home", stakeUsd: 500 },
    { label: "Away", stakeUsd: 0 },
  ]);
  check("nothing on the other side is voided", oneSided.skewed);
  check("its share is 100%", near(oneSided.topShare!, 1));

  const lopsided = checkSkew([
    { label: "Home", stakeUsd: 9500 },
    { label: "Away", stakeUsd: 500 },
  ]);
  check("95/5 is voided", lopsided.skewed);
}

console.log("\nAn empty market is not a skewed one");
{
  const empty = checkSkew([
    { label: "Home", stakeUsd: 0 },
    { label: "Away", stakeUsd: 0 },
  ]);
  check("no bets means nothing to void", !empty.skewed);
  check("no share to report", empty.topShare === null);
  check("pool is zero", empty.poolUsd === 0);
  check("no outcomes at all is handled", checkSkew([]).skewed === false);
}

console.log("\nThree-way markets use the same rule");
{
  // No single outcome is over the line even though one leads comfortably.
  const spread = checkSkew([
    { label: "A", stakeUsd: 700 },
    { label: "B", stakeUsd: 200 },
    { label: "C", stakeUsd: 100 },
  ]);
  check("70/20/10 stands", !spread.skewed);

  const dominant = checkSkew([
    { label: "A", stakeUsd: 900 },
    { label: "B", stakeUsd: 60 },
    { label: "C", stakeUsd: 40 },
  ]);
  check("90/6/4 is voided even though two sides are backed", dominant.skewed);
}

console.log("\nBetting closes before kickoff, not at it");
{
  const kickoff = new Date("2026-09-01T17:00:00Z");
  const closes = bettingClosesAt(kickoff);
  check("closes 30 minutes earlier", kickoff.getTime() - closes.getTime() === BETTING_CLOSES_BEFORE_KICKOFF_MS);
  check("that is 30 minutes", BETTING_CLOSES_BEFORE_KICKOFF_MS === 30 * 60 * 1000);
  check("accepts an ISO string too", bettingClosesAt(kickoff.toISOString()).getTime() === closes.getTime());
}

console.log(failures === 0 ? "\nAll rule checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
