// Run: npx tsx lib/probets/lifecycle.test.mts
import { isAutoOpenEligible, planCloseTime } from "./lifecycle.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const H = 3600_000;
const now = Date.parse("2026-10-01T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const game = (o: Partial<Parameters<typeof isAutoOpenEligible>[0]>) => ({
  league: "nfl" as const, homeRank: null, awayRank: null, startsAt: iso(now + 48 * H), state: "pre", completed: false, ...o,
});

console.log("\nWhich games open automatically");
check("every NFL game", isAutoOpenEligible(game({}), now));
check("unranked college game does not", !isAutoOpenEligible(game({ league: "ncaaf" }), now));
check("college game with a ranked home team does", isAutoOpenEligible(game({ league: "ncaaf", homeRank: 12 }), now));
check("college game with a ranked away team does", isAutoOpenEligible(game({ league: "ncaaf", awayRank: 25 }), now));
check("a game already under way does not", !isAutoOpenEligible(game({ state: "in" }), now));
check("a finished game does not", !isAutoOpenEligible(game({ completed: true, state: "post" }), now));
check("a game whose betting would already be closed does not",
  !isAutoOpenEligible(game({ startsAt: iso(now + 20 * 60_000) }), now));

console.log("\nClose time follows the game");
const kickoff = now + 48 * H;
const close = kickoff - 30 * 60_000;

let p = planCloseTime({ startsAt: iso(kickoff), currentClosesAt: iso(close), betCount: 5, now });
check("unchanged kickoff leaves the close alone", !p.changed && p.closesAt === iso(close));

p = planCloseTime({ startsAt: iso(kickoff + 2 * H), currentClosesAt: iso(close), betCount: 0, now });
check("moved later with no bets moves the close later", p.changed && p.closesAt === iso(close + 2 * H));

p = planCloseTime({ startsAt: iso(kickoff + 2 * H), currentClosesAt: iso(close), betCount: 1, now });
check("moved later with bets keeps the close", !p.changed && p.closesAt === iso(close));

p = planCloseTime({ startsAt: iso(kickoff - 24 * H), currentClosesAt: iso(close), betCount: 3, now });
check("moved earlier, still in the future: close moves earlier", p.changed && p.closesAt === iso(close - 24 * H));
check("...and no bet needs refunding", p.refundBetsPlacedAfter === null);

const earlyKickoff = now + 10 * 60_000; // ESPN now says kickoff is in 10 minutes
p = planCloseTime({ startsAt: iso(earlyKickoff), currentClosesAt: iso(close), betCount: 3, now });
check("moved so early the close has passed: close moves to the real one", p.changed && p.closesAt === iso(earlyKickoff - 30 * 60_000));
check("...and bets after the real close are refunded", p.refundBetsPlacedAfter === iso(earlyKickoff - 30 * 60_000));

if (failures) { console.log(`\n${failures} lifecycle check(s) failed.`); process.exit(1); }
console.log("\nAll lifecycle checks passed.");
