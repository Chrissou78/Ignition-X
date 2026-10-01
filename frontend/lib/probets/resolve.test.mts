// Run: npx tsx lib/probets/resolve.test.mts
import { resolveMarket, type ResolveInput } from "./resolve.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const now = Date.parse("2026-10-05T12:00:00Z");
const noLaunch = async () => null;
const moneyline = (event: ResolveInput["event"]): ResolveInput => ({
  market: { kind: "moneyline", subject: null, closes_at: "2026-10-04T16:30:00Z", created_at: "2026-10-01T00:00:00Z" },
  outcomes: [{ id: 1, label: "Patriots", resolver: { side: "away" } }, { id: 2, label: "Bills", resolver: { side: "home" } }],
  event, now, findLaunch: noLaunch,
});
const ev = (home: number | null, away: number | null, completed = true) =>
  ({ league: "nfl", event_id: "401", home_score: home, away_score: away, completed });

console.log("\nMatch winner");
let r = await resolveMarket(moneyline(ev(27, 20)));
check("home win settles on the home outcome", r?.outcomeId === 2, JSON.stringify(r));
check("source names ESPN and the score", r?.source === "espn:nfl/401 20-27", r?.source);
r = await resolveMarket(moneyline(ev(17, 24)));
check("away win settles on the away outcome", r?.outcomeId === 1);
r = await resolveMarket(moneyline(ev(20, 20)));
check("a tie refunds (null outcome)", r !== null && r.outcomeId === null && r.label === "tie");
r = await resolveMarket(moneyline(ev(7, 3, false)));
check("an unfinished game waits", r === null);
r = await resolveMarket({ ...moneyline(ev(27, 20)), outcomes: [{ id: 1, label: "A", resolver: null }, { id: 2, label: "B", resolver: null }] });
check("a market without resolvers waits for an operator", r === null);

const bonds = (graduated: { graduated: boolean; graduated_at: string | null } | null, resolveBy: string): ResolveInput => ({
  market: { kind: "token_bonds", subject: { token: "0xabc", resolveBy }, closes_at: resolveBy, created_at: "2026-10-01T00:00:00Z" },
  outcomes: [{ id: 10, label: "Yes", resolver: { bonds: true } }, { id: 11, label: "No", resolver: { bonds: false } }],
  event: null, now, findLaunch: async () => graduated,
});

console.log("\nWill this token bond?");
r = await resolveMarket(bonds({ graduated: true, graduated_at: "2026-10-03T00:00:00Z" }, "2026-10-10T00:00:00Z"));
check("graduated settles yes", r?.outcomeId === 10);
r = await resolveMarket(bonds({ graduated: false, graduated_at: null }, "2026-10-04T00:00:00Z"));
check("not graduated past the deadline settles no", r?.outcomeId === 11);
r = await resolveMarket(bonds({ graduated: false, graduated_at: null }, "2026-10-10T00:00:00Z"));
check("not graduated before the deadline waits", r === null);

const nextBond = (launches: Record<string, { graduated: boolean; graduated_at: string | null }>, resolveBy: string): ResolveInput => ({
  market: { kind: "next_bond", subject: { resolveBy }, closes_at: resolveBy, created_at: "2026-10-02T00:00:00Z" },
  outcomes: [
    { id: 20, label: "$A", resolver: { token: "0xa" } },
    { id: 21, label: "$B", resolver: { token: "0xb" } },
  ],
  event: null, now, findLaunch: async (t) => launches[t] ?? null,
});

console.log("\nWhich bonds first?");
r = await resolveMarket(nextBond({
  "0xa": { graduated: true, graduated_at: "2026-10-04T10:00:00Z" },
  "0xb": { graduated: true, graduated_at: "2026-10-03T10:00:00Z" },
}, "2026-10-10T00:00:00Z"));
check("the earliest graduation after opening wins", r?.outcomeId === 21);
r = await resolveMarket(nextBond({
  "0xa": { graduated: true, graduated_at: "2026-10-01T10:00:00Z" },
  "0xb": { graduated: false, graduated_at: null },
}, "2026-10-10T00:00:00Z"));
check("a token that bonded before the market opened does not count", r === null);
r = await resolveMarket(nextBond({}, "2026-10-04T00:00:00Z"));
check("nobody bonded by the deadline refunds", r !== null && r.outcomeId === null);

console.log("\nDeadlines and grace");
r = await resolveMarket(bonds({ graduated: true, graduated_at: "2026-10-04T06:00:00Z" }, "2026-10-04T00:00:00Z"));
check("a graduation after the deadline is not yes", r?.outcomeId === 11, JSON.stringify(r));
r = await resolveMarket(bonds({ graduated: true, graduated_at: null }, "2026-10-04T00:00:00Z"));
check("graduated with no time waits for an operator", r === null);
r = await resolveMarket(bonds({ graduated: false, graduated_at: null }, "2026-10-05T11:45:00Z"));
check("not graduated, deadline 15 min ago: still inside the grace period", r === null);
r = await resolveMarket(nextBond({
  "0xa": { graduated: true, graduated_at: "2026-10-04T06:00:00Z" },
}, "2026-10-04T00:00:00Z"));
check("a next_bond graduation after the deadline does not win; window over refunds", r !== null && r.outcomeId === null, JSON.stringify(r));
r = await resolveMarket(nextBond({
  "0xa": { graduated: true, graduated_at: null },
}, "2026-10-10T00:00:00Z"));
check("next_bond with an untimed graduation waits for an operator", r === null);

console.log("\nHand-settled kinds");
r = await resolveMarket({ ...moneyline(ev(27, 20)), market: { ...moneyline(ev(27, 20)).market, kind: "first_score" } });
check("first_score is never settled automatically", r === null);

if (failures) { console.log(`\n${failures} resolve check(s) failed.`); process.exit(1); }
console.log("\nAll resolve checks passed.");
