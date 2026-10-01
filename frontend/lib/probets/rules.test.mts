// Run: npx tsx lib/probets/rules.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { checkSkew, bettingClosesAt, MAX_OUTCOME_SHARE, BETTING_CLOSES_BEFORE_KICKOFF_MS, boostTokenAddresses, isBoostToken, boostMultiplierFor } from "./rules.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;

console.log("\nA balanced market is fine");
{
  const s = checkSkew([
    { label: "Home", stakeEth: 600 },
    { label: "Away", stakeEth: 400 },
  ]);
  check("not skewed at 60/40", !s.skewed);
  check("reports the leading side", s.topLabel === "Home");
  check("reports its share", near(s.topShare!, 0.6));
  check("reports the pool", s.poolEth === 1000);
}

console.log("\nThe limit is a limit, not a target");
{
  // Exactly at the line is allowed; the rule is "more than", so an 80/20
  // market is the thinnest counterpart that still stands.
  const at = checkSkew([
    { label: "Home", stakeEth: 800 },
    { label: "Away", stakeEth: 200 },
  ]);
  check(`exactly ${MAX_OUTCOME_SHARE * 100}% survives`, !at.skewed, String(at.topShare));

  const over = checkSkew([
    { label: "Home", stakeEth: 801 },
    { label: "Away", stakeEth: 199 },
  ]);
  check("one unit over the limit is voided", over.skewed, String(over.topShare));
}

console.log("\nThe cases the rule exists for");
{
  const oneSided = checkSkew([
    { label: "Home", stakeEth: 500 },
    { label: "Away", stakeEth: 0 },
  ]);
  check("nothing on the other side is voided", oneSided.skewed);
  check("its share is 100%", near(oneSided.topShare!, 1));

  const lopsided = checkSkew([
    { label: "Home", stakeEth: 9500 },
    { label: "Away", stakeEth: 500 },
  ]);
  check("95/5 is voided", lopsided.skewed);
}

console.log("\nAn empty market is not a skewed one");
{
  const empty = checkSkew([
    { label: "Home", stakeEth: 0 },
    { label: "Away", stakeEth: 0 },
  ]);
  check("no bets means nothing to void", !empty.skewed);
  check("no share to report", empty.topShare === null);
  check("pool is zero", empty.poolEth === 0);
  check("no outcomes at all is handled", checkSkew([]).skewed === false);
}

console.log("\nThree-way markets use the same rule");
{
  // No single outcome is over the line even though one leads comfortably.
  const spread = checkSkew([
    { label: "A", stakeEth: 700 },
    { label: "B", stakeEth: 200 },
    { label: "C", stakeEth: 100 },
  ]);
  check("70/20/10 stands", !spread.skewed);

  const dominant = checkSkew([
    { label: "A", stakeEth: 900 },
    { label: "B", stakeEth: 60 },
    { label: "C", stakeEth: 40 },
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

console.log("\nBoost tokens and eligibility");
{
  process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKENS =
    "0xcC142366735c882F7885d3c747db99e45E13E453, 0x5E453647539D4DD766D7C4c3D6CE589900D39415,not-an-address";
  delete process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN;
  const list = boostTokenAddresses();
  check("both boost tokens are read, lowercased", list.length === 2 && list.includes("0xcc142366735c882f7885d3c747db99e45e13e453"), JSON.stringify(list));
  check("a malformed entry is ignored", !list.some((a) => a.includes("not")));
  check("isBoostToken matches regardless of case", isBoostToken("0x5E453647539D4DD766D7C4c3D6CE589900D39415"));
  check("isBoostToken refuses others", !isBoostToken("0x0000000000000000000000000000000000000001"));

  process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKENS = "";
  process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN = "0xcC142366735c882F7885d3c747db99e45E13E453";
  check("the older single-token setting is still read", boostTokenAddresses().length === 1);
  delete process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN;
  check("nothing configured means no boost tokens", boostTokenAddresses().length === 0);

  check("holdings worth the stake give the full boost", boostMultiplierFor(100, 100) === 1.5);
  check("holdings worth more are capped at the full boost", boostMultiplierFor(250, 100) === 1.5);
  check("holdings worth half the stake boost half of it", boostMultiplierFor(50, 100) === 1.25, String(boostMultiplierFor(50, 100)));
  check("a quarter covered", boostMultiplierFor(25, 100) === 1.125, String(boostMultiplierFor(25, 100)));
  check("stored to four decimals", boostMultiplierFor(1, 3) === 1.1667, String(boostMultiplierFor(1, 3)));
  check("nothing held is an ordinary bet", boostMultiplierFor(0, 100) === 1);
  check("a zero stake is an ordinary bet", boostMultiplierFor(100, 0) === 1);
  check("an unpriced holding is an ordinary bet", boostMultiplierFor(NaN, 10) === 1);
}

console.log(failures === 0 ? "\nAll rule checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
