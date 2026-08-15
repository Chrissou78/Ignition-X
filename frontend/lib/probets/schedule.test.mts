// Run: npx tsx lib/probets/schedule.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import {
  decideSync,
  describeNextDue,
  PRE_KICKOFF_WINDOW_MS,
  POST_KICKOFF_WINDOW_MS,
  IDLE_REFRESH_MS,
} from "./schedule.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const NOW = Date.UTC(2026, 8, 6, 17, 0, 0); // a Sunday afternoon
const h = (n: number) => n * 3600_000;
const m = (n: number) => n * 60_000;
const fresh = NOW - m(5); // scoreboard pulled recently

console.log("\nQuiet hours cost nothing");
{
  const d = decideSync({
    now: NOW,
    upcomingKickoffs: [NOW + h(48)],
    openMarketCloses: [NOW + h(48) - m(30)],
    lastFixtureSyncAt: fresh,
  });
  check("no scoreboard call two days out", !d.fetchScoreboard);
  check("says why", d.reason === "nothing in play");
  // With a game that far off, the routine idle refresh comes round long
  // before the pre-kickoff window does — so THAT is the next thing due.
  check("next due is the idle refresh, the soonest of the three", d.nextDueAt === fresh + IDLE_REFRESH_MS);

  // Bring the fixture inside the idle window and the kickoff wins instead.
  const soon = decideSync({
    now: NOW,
    upcomingKickoffs: [NOW + h(3)],
    openMarketCloses: [NOW + h(3) - m(30)],
    lastFixtureSyncAt: fresh,
  });
  check("a nearer kickoff takes precedence", soon.nextDueAt === NOW + h(3) - PRE_KICKOFF_WINDOW_MS);
}

console.log("\nThe window opens before kickoff");
{
  const kickoff = NOW + PRE_KICKOFF_WINDOW_MS + m(1);
  check(
    "one minute early: still quiet",
    !decideSync({ now: NOW, upcomingKickoffs: [kickoff], openMarketCloses: [], lastFixtureSyncAt: fresh }).fetchScoreboard
  );
  check(
    "one minute later: polling",
    decideSync({ now: NOW + m(2), upcomingKickoffs: [kickoff], openMarketCloses: [], lastFixtureSyncAt: fresh })
      .fetchScoreboard
  );
  // The window has to open BEFORE betting closes, or the last numbers a
  // bettor sees are older than the market they are betting into.
  check("window opens before betting closes", PRE_KICKOFF_WINDOW_MS > m(30));
}

console.log("\nA game in progress keeps it polling");
{
  const d = decideSync({
    now: NOW,
    upcomingKickoffs: [NOW - h(2)], // kicked off two hours ago
    openMarketCloses: [],
    lastFixtureSyncAt: fresh,
  });
  check("mid-game is polled", d.fetchScoreboard);
  check("reason names the fixture count", d.reason.includes("1 fixture"));
}

console.log("\nAnd stops once it can't still be running");
{
  const long = decideSync({
    now: NOW,
    upcomingKickoffs: [NOW - POST_KICKOFF_WINDOW_MS - m(1)],
    openMarketCloses: [],
    lastFixtureSyncAt: fresh,
  });
  check("a fixture past the window is not polled for", !long.fetchScoreboard);
  // Six hours covers overtime and a weather delay without polling all night.
  check("the window is long enough for a real game", POST_KICKOFF_WINDOW_MS >= h(5));
}

console.log("\nStale fixtures get refreshed even with nothing on");
{
  const stale = decideSync({
    now: NOW,
    upcomingKickoffs: [NOW + h(72)],
    openMarketCloses: [],
    lastFixtureSyncAt: NOW - IDLE_REFRESH_MS - m(1),
  });
  check("refreshed when stale", stale.fetchScoreboard);
  check("reason says how old", stale.reason.includes("last pulled"));

  const never = decideSync({
    now: NOW,
    upcomingKickoffs: [],
    openMarketCloses: [],
    lastFixtureSyncAt: null,
  });
  check("a database that has never synced always syncs", never.fetchScoreboard);
  check("and says so plainly", never.reason.includes("never"));
}

console.log("\nNothing at all is a valid state");
{
  const d = decideSync({ now: NOW, upcomingKickoffs: [], openMarketCloses: [], lastFixtureSyncAt: fresh });
  check("no fixtures, no panic", !d.fetchScoreboard);
  check("next due is the idle refresh", d.nextDueAt === fresh + IDLE_REFRESH_MS);
}

console.log("\nMany fixtures — a real Sunday slate");
{
  const kickoffs = [NOW + m(20), NOW + m(30), NOW + h(3), NOW + h(48)];
  const d = decideSync({ now: NOW, upcomingKickoffs: kickoffs, openMarketCloses: [], lastFixtureSyncAt: fresh });
  check("polls when several are imminent", d.fetchScoreboard);
  check("counts only the ones in the window", d.reason.includes("2 fixtures"), d.reason);
}

console.log("\nThe countdown reads like a human wrote it");
{
  check("minutes", describeNextDue(NOW + m(14), NOW) === "in 14m");
  check("hours and minutes", describeNextDue(NOW + h(2) + m(30), NOW) === "in 2h 30m");
  check("days", describeNextDue(NOW + h(50), NOW) === "in 2d 2h");
  check("past due", describeNextDue(NOW - m(5), NOW) === "now");
  check("nothing scheduled", describeNextDue(null, NOW) === "nothing scheduled");
}

console.log(failures === 0 ? "\nAll schedule checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
