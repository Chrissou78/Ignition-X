// Run: npx tsx lib/probets/espn.test.mts
// Standalone script, same style as odds.test.mts.
import { parseScoreboard, parseAmerican } from "./espn.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const competitor = (side: "home" | "away", name: string, abbr: string, rank: number | null, score?: string) => ({
  homeAway: side,
  score,
  team: { displayName: name, abbreviation: abbr, logo: `https://x/${abbr}.png` },
  ...(rank === null ? {} : { curatedRank: { current: rank } }),
});

const json = {
  season: { year: 2026, type: 2 },
  week: { number: 5 },
  events: [
    {
      id: "401",
      date: "2026-10-04T17:00Z",
      name: "New England Patriots at Buffalo Bills",
      shortName: "NE @ BUF",
      status: { type: { state: "pre", completed: false } },
      competitions: [{
        competitors: [competitor("home", "Buffalo Bills", "BUF", 99), competitor("away", "New England Patriots", "NE", 99)],
        odds: [{
          provider: { name: "DraftKings" },
          spread: -6.5,
          overUnder: 48.5,
          moneyline: { home: { close: { odds: "-290" } }, away: { close: { odds: "+235" } } },
        }],
      }],
    },
    {
      id: "402",
      date: "2026-10-03T19:30Z",
      name: "Iowa at Ohio State",
      status: { type: { state: "post", completed: true } },
      competitions: [{
        competitors: [competitor("home", "Ohio State", "OSU", 3, "31"), competitor("away", "Iowa", "IOWA", null, "17")],
      }],
    },
    { id: "403", date: "2026-10-03T19:30Z", competitions: [{ competitors: [] }] },
    {
      id: "404",
      date: "2026-10-03T19:30Z",
      name: "Navy at Army",
      status: { type: { state: "post", completed: true } },
      competitions: [{
        competitors: [
          { homeAway: "home", score: null, team: { displayName: "Army", abbreviation: "ARMY" } },
          { homeAway: "away", score: "", team: { displayName: "Navy", abbreviation: "NAVY" } },
        ],
      }],
    },
  ],
};

console.log("\nAmerican odds strings");
check("+235 reads as 235", parseAmerican("+235") === 235);
check("-290 reads as -290", parseAmerican("-290") === -290);
check("EVEN reads as 100", parseAmerican("EVEN") === 100);
check("garbage reads as null", parseAmerican("n/a") === null);
check("missing reads as null", parseAmerican(undefined) === null);

const events = parseScoreboard(json, "nfl");

console.log("\nEvents");
check("a fixture with no teams is dropped", events.length === 3, String(events.length));
const nfl = events.find((e) => e.eventId === "401")!;
const ncaa = events.find((e) => e.eventId === "402")!;
check("kickoff is ISO", nfl.startsAt === "2026-10-04T17:00:00.000Z", nfl.startsAt);
check("week is read", nfl.week === 5);

console.log("\nRankings");
check("99 means unranked", nfl.homeRank === null && nfl.awayRank === null);
check("a top-25 rank is kept", ncaa.homeRank === 3);
check("no curatedRank is unranked", ncaa.awayRank === null);

console.log("\nSportsbook line");
check("provider is read", nfl.line?.provider === "DraftKings");
check("home moneyline", nfl.line?.homeMoneyline === -290);
check("away moneyline", nfl.line?.awayMoneyline === 235);
check("spread", nfl.line?.spread === -6.5);
check("over/under", nfl.line?.overUnder === 48.5);
check("no odds block means no line", ncaa.line === null);
check("final score still parsed", ncaa.homeScore === 31 && ncaa.awayScore === 17 && ncaa.completed);

console.log("\nMissing scores");
const noScore = events.find((e) => e.eventId === "404")!;
check("a null score is null, not 0", noScore.homeScore === null);
check("an empty score is null, not 0", noScore.awayScore === null);

if (failures) { console.log(`\n${failures} espn check(s) failed.`); process.exit(1); }
console.log("\nAll espn checks passed.");
