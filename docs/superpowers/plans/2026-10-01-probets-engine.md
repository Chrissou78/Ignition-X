# PROBETS Engine Implementation Plan (Plan 1 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the PROBETS web cron with a worker process in the indexer package that pulls fixtures, opens markets automatically, keeps close times in step with kickoffs, closes, voids and settles on its own, and stores sportsbook reference odds for display.

**Architecture:** A new long-running process, `indexer/src/probets/worker.ts`, run under PM2 as `hoodxchange-probets`. The pure rules (odds, settlement maths, schedule, ESPN parsing, resolution, lifecycle) stay in `frontend/lib/probets/` as the single implementation; the worker imports them through `indexer/src/probets/shared.ts`. Database jobs live in the worker; the database functions (`place_probets_bet`, `apply_probets_settlement`) remain the security boundary.

**Tech Stack:** TypeScript run with `tsx`, Supabase JS v2 (service role), Postgres (Supabase), viem (not needed in this plan), ESPN public scoreboard API, Telegram Bot HTTP API.

**Spec:** `docs/superpowers/specs/2026-10-01-probets-automation-design.md` (sections 1, 2, 6, and the reference-odds part of 2). Plan 2 covers money (ETH accounting, deposits, payouts); Plan 3 user markets and history; Plan 4 user docs.

## Global Constraints

- Unit of account in this plan stays **USD** (current schema). ETH accounting is Plan 2; do not rename `*_usd` columns here.
- Betting closes **30 minutes before kickoff** (`BETTING_CLOSES_BEFORE_KICKOFF_MS` in `frontend/lib/probets/rules.ts`). Never change it.
- A close time is **never moved later once a bet has been placed** on the market.
- A market is voided at close when one outcome holds **more than 80%** of the pool (`MAX_OUTCOME_SHARE = 0.8`).
- Auto-open: **every NFL game**, plus **NCAA games where either team is ranked 1–25**. ESPN reports unranked as `99`.
- Nothing is ever settled without a source; a moneyline still unsettled **8 hours after kickoff** raises an alert.
- ESPN feed failing (both leagues) for **more than 2 hours** raises an alert.
- Worker tick: **every 60 seconds**; bond-market pass: **every 10 seconds**; one mutex for both.
- Reference odds are display only, labelled "via ESPN", **no sportsbook logos or links**.
- Tests follow the repo's standalone-script style (`check(name, cond)`, exit code 1 on failure), run with `npx tsx <file>`.
- Code comments follow the repo's existing voice: explain *why*, in full sentences.

## File Map

Shared pure logic (frontend, imported by the worker):
- Modify `frontend/lib/probets/espn.ts` — extract `parseScoreboard`; add ranks and sportsbook line.
- Create `frontend/lib/probets/espn.test.mts`
- Create `frontend/lib/probets/lifecycle.ts` — `isAutoOpenEligible`, `planCloseTime`.
- Create `frontend/lib/probets/lifecycle.test.mts`
- Create `frontend/lib/probets/resolve.ts` — `resolveMarket` (moved out of the sync route).
- Create `frontend/lib/probets/resolve.test.mts`
- Modify `frontend/lib/probets/settle.ts` — database client injected; relative imports.
- Modify `frontend/lib/probets/types.ts` — `WorkerReport`, `MarketLine`; `MarketView.event.line`.

Database:
- Create `indexer/migrations/2026-10-01-probets-engine.sql`

Worker (indexer):
- Create `indexer/src/probets/shared.ts` — the one place the worker reaches into `frontend/lib/probets/`.
- Create `indexer/src/probets/alerts.ts`
- Create `indexer/src/probets/fixtures.ts`
- Create `indexer/src/probets/autoOpen.ts`
- Create `indexer/src/probets/closeTimes.ts`
- Create `indexer/src/probets/closeAndVoid.ts`
- Create `indexer/src/probets/settleJob.ts`
- Create `indexer/src/probets/watchdog.ts`
- Create `indexer/src/probets/worker.ts`
- Modify `indexer/package.json` — `probets` and `test:probets` scripts.

Frontend wiring:
- Modify `frontend/app/api/probets/admin/settle/route.ts` — pass the client to `settleProbetsMarket`.
- Replace `frontend/app/api/probets/admin/sync/route.ts` — read-only worker status.
- Modify `frontend/app/[chain]/bet/admin/page.tsx` — `SyncPanel` shows worker status.
- Modify `frontend/app/api/probets/markets/route.ts` — return the sportsbook line.
- Modify `frontend/components/probets/MarketCard.tsx` — show the line.
- Delete `scripts/probets-sync.sh`

Docs:
- Modify `docs/superpowers/specs/2026-10-01-probets-automation-design.md` — two corrections (Task 1).
- Create `docs/probets-worker.md` — deploy and operations runbook.

---

### Task 1: Make settlement shareable, and correct the spec

`settle.ts` imports its database client and `odds` through the Next.js `@/` alias, which only resolves inside the frontend. Injecting the client and using relative imports lets the worker call the same function.

**Files:**
- Modify: `frontend/lib/probets/settle.ts`
- Modify: `frontend/app/api/probets/admin/settle/route.ts:50-54`
- Modify: `frontend/app/api/probets/admin/sync/route.ts` (two call sites)
- Modify: `docs/superpowers/specs/2026-10-01-probets-automation-design.md`

**Interfaces:**
- Produces: `settleProbetsMarket(db: SupabaseClient, marketId: number, winningOutcomeId: number | null, source: string, attempt?: number): Promise<SettleResult>`

- [ ] **Step 1: Change `settle.ts` imports and signature**

In `frontend/lib/probets/settle.ts`, replace:

```ts
import { probetsDb } from "@/lib/probets/db";
import { settleMarket, roundSettlementToCents } from "@/lib/probets/odds";
```

with:

```ts
import type { SupabaseClient } from "@supabase/supabase-js";
// Relative, not "@/lib/...": the PROBETS worker in indexer/ imports this file
// directly, and the @/ alias only exists inside the Next.js app.
import { settleMarket, roundSettlementToCents } from "./odds";
```

Replace the function header:

```ts
export async function settleProbetsMarket(
  marketId: number,
  winningOutcomeId: number | null,
  source: string,
  attempt = 0
): Promise<SettleResult> {
  const { data: bets, error } = await probetsDb
```

with:

```ts
export async function settleProbetsMarket(
  db: SupabaseClient,
  marketId: number,
  winningOutcomeId: number | null,
  source: string,
  attempt = 0
): Promise<SettleResult> {
  const { data: bets, error } = await db
```

Replace `const { data, error: applyError } = await probetsDb.rpc("apply_probets_settlement", {` with `const { data, error: applyError } = await db.rpc("apply_probets_settlement", {`.

Replace `return settleProbetsMarket(marketId, winningOutcomeId, source, attempt + 1);` with `return settleProbetsMarket(db, marketId, winningOutcomeId, source, attempt + 1);`.

- [ ] **Step 2: Update the callers**

In `frontend/app/api/probets/admin/settle/route.ts`, replace:

```ts
  const result = await settleProbetsMarket(
    Number(marketId),
```

with:

```ts
  const result = await settleProbetsMarket(
    probetsDb,
    Number(marketId),
```

In `frontend/app/api/probets/admin/sync/route.ts`, replace `const result = await settleProbetsMarket(m.id, null, source);` with `const result = await settleProbetsMarket(probetsDb, m.id, null, source);` and replace `const result = await settleProbetsMarket(m.id, decision.outcomeId, decision.source);` with `const result = await settleProbetsMarket(probetsDb, m.id, decision.outcomeId, decision.source);`. (This route is replaced in Task 8; it must still compile until then.)

- [ ] **Step 3: Type-check the frontend**

Run: `cd frontend && npx tsc --noEmit --incremental false -p .`
Expected: no output, exit code 0.

- [ ] **Step 4: Confirm the shared tests still pass**

Run: `cd frontend && npx tsx lib/probets/odds.test.mts && npx tsx lib/probets/rules.test.mts && npx tsx lib/probets/schedule.test.mts`
Expected: `All odds checks passed.`, `All rule checks passed.`, `All schedule checks passed.`

- [ ] **Step 5: Correct the spec**

In `docs/superpowers/specs/2026-10-01-probets-automation-design.md`:

Replace `At close, a
pool where one outcome holds over 95% is refunded.` with `At close, a
pool where one outcome holds over 80% is refunded.`

Replace the paragraph beginning `The pure logic it needs (odds, settlement maths, rules, schedule, ESPN
parsing) moves from` and ending `remaining API routes use.` with:

```markdown
The pure logic (odds, settlement maths, rules, schedule, ESPN parsing,
market resolution, lifecycle rules) stays in `frontend/lib/probets/` as the
single implementation, with its tests. The worker imports it through one
file, `indexer/src/probets/shared.ts`, so the page, the API and the worker
cannot disagree about a rule.
```

- [ ] **Step 6: Commit**

```bash
git add frontend/lib/probets/settle.ts frontend/app/api/probets/admin/settle/route.ts frontend/app/api/probets/admin/sync/route.ts docs/superpowers/specs/2026-10-01-probets-automation-design.md
git commit -m "PROBETS: settlement takes its database client, so the worker can share it"
```

---

### Task 2: ESPN parser reads rankings and the sportsbook line

**Files:**
- Modify: `frontend/lib/probets/espn.ts`
- Create: `frontend/lib/probets/espn.test.mts`

**Interfaces:**
- Produces:
  - `interface EspnLine { provider: string | null; homeMoneyline: number | null; awayMoneyline: number | null; spread: number | null; overUnder: number | null }`
  - `EspnEvent` gains `homeRank: number | null; awayRank: number | null; line: EspnLine | null`
  - `parseScoreboard(json: unknown, league: LeagueKey): EspnEvent[]`
  - `parseAmerican(v: unknown): number | null`

- [ ] **Step 1: Write the failing test**

Create `frontend/lib/probets/espn.test.mts`:

```ts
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
check("a fixture with no teams is dropped", events.length === 2, String(events.length));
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

if (failures) { console.log(`\n${failures} espn check(s) failed.`); process.exit(1); }
console.log("\nAll espn checks passed.");
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd frontend && npx tsx lib/probets/espn.test.mts`
Expected: FAIL — `parseScoreboard` and `parseAmerican` are not exported (SyntaxError on the import).

- [ ] **Step 3: Implement**

In `frontend/lib/probets/espn.ts`, add after the `EspnEvent` interface's `completed: boolean;` line (inside the interface):

```ts
  /** AP ranking, 1–25. Null when unranked — ESPN reports that as 99. */
  homeRank: number | null;
  awayRank: number | null;
  /** The sportsbook line ESPN carries for the game, for reference only:
   *  PROBETS pays from its own pool and never from this. */
  line: EspnLine | null;
```

Add above the `EspnEvent` interface:

```ts
export interface EspnLine {
  provider: string | null;
  /** American odds, e.g. -290 / +235. */
  homeMoneyline: number | null;
  awayMoneyline: number | null;
  spread: number | null;
  overUnder: number | null;
}
```

Add after the `num` helper:

```ts
/** "+235" → 235, "-290" → -290, "EVEN" → 100. Anything else is null: the
 *  line is a reference, so an unreadable one is simply not shown. */
export function parseAmerican(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim().toUpperCase();
  if (s === "EVEN" || s === "EV") return 100;
  if (!/^[+-]?\d+$/.test(s)) return null;
  return Number(s);
}

/** ESPN uses 99 for "unranked"; only a real 1–25 ranking is kept. */
function rank(c: any): number | null {
  const r = num(c?.curatedRank?.current);
  return r !== null && r >= 1 && r <= 25 ? r : null;
}

function readLine(competition: any): EspnLine | null {
  const o = Array.isArray(competition?.odds) ? competition.odds[0] : null;
  if (!o) return null;
  const ml = o?.moneyline;
  const line: EspnLine = {
    provider: o?.provider?.name ? String(o.provider.name) : null,
    homeMoneyline: parseAmerican(ml?.home?.close?.odds ?? ml?.home?.open?.odds ?? o?.homeTeamOdds?.moneyLine),
    awayMoneyline: parseAmerican(ml?.away?.close?.odds ?? ml?.away?.open?.odds ?? o?.awayTeamOdds?.moneyLine),
    spread: num(o?.spread),
    overUnder: num(o?.overUnder),
  };
  const empty =
    line.homeMoneyline === null && line.awayMoneyline === null && line.spread === null && line.overUnder === null;
  return empty ? null : line;
}

/** One league's scoreboard JSON into fixtures. Pure, so it is testable
 *  without the network; every field is optional because the API is
 *  unofficial and a shape change must degrade to "no fixtures". */
export function parseScoreboard(json: unknown, league: LeagueKey): EspnEvent[] {
  const root = json as any;
  const events: any[] = Array.isArray(root?.events) ? root.events : [];

  return events.flatMap((e): EspnEvent[] => {
    const competition = e?.competitions?.[0];
    const competitors: any[] = Array.isArray(competition?.competitors) ? competition.competitors : [];
    const home = competitors.find((c) => c?.homeAway === "home");
    const away = competitors.find((c) => c?.homeAway === "away");

    // A fixture with no id, no kickoff or only one side named cannot be bet on
    // or settled, so it is dropped rather than stored half-formed.
    if (!e?.id || !e?.date || !home?.team?.displayName || !away?.team?.displayName) return [];

    return [{
      league,
      eventId: String(e.id),
      name: String(e.name ?? `${away.team.displayName} at ${home.team.displayName}`),
      shortName: e.shortName ? String(e.shortName) : null,
      startsAt: new Date(e.date).toISOString(),
      seasonYear: num(root?.season?.year),
      seasonType: num(root?.season?.type),
      week: num(root?.week?.number),
      homeTeam: String(home.team.displayName),
      homeAbbr: home.team.abbreviation ? String(home.team.abbreviation) : null,
      homeLogo: home.team.logo ? String(home.team.logo) : null,
      awayTeam: String(away.team.displayName),
      awayAbbr: away.team.abbreviation ? String(away.team.abbreviation) : null,
      awayLogo: away.team.logo ? String(away.team.logo) : null,
      homeScore: num(home.score),
      awayScore: num(away.score),
      state: String(e?.status?.type?.state ?? competition?.status?.type?.state ?? "pre"),
      completed: Boolean(e?.status?.type?.completed ?? competition?.status?.type?.completed),
      homeRank: rank(home),
      awayRank: rank(away),
      line: readLine(competition),
    }];
  });
}
```

Then, in `fetchScoreboard`, replace everything from `const json = (await res.json()) as any;` to the end of the function body (the `events.flatMap(...)` block and its `});`) with:

```ts
  return parseScoreboard(await res.json(), league);
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend && npx tsx lib/probets/espn.test.mts`
Expected: every line `ok`, then `All espn checks passed.`

- [ ] **Step 5: Type-check and commit**

Run: `cd frontend && npx tsc --noEmit --incremental false -p .`
Expected: exit code 0.

```bash
git add frontend/lib/probets/espn.ts frontend/lib/probets/espn.test.mts
git commit -m "PROBETS: read AP rankings and the sportsbook line from the ESPN scoreboard"
```

---

### Task 3: Lifecycle rules — which games auto-open, and where a close time goes

**Files:**
- Create: `frontend/lib/probets/lifecycle.ts`
- Create: `frontend/lib/probets/lifecycle.test.mts`

**Interfaces:**
- Consumes: `BETTING_CLOSES_BEFORE_KICKOFF_MS`, `bettingClosesAt` from `./rules`
- Produces:
  - `interface AutoOpenCandidate { league: "nfl" | "ncaaf"; homeRank: number | null; awayRank: number | null; startsAt: string; state: string; completed: boolean }`
  - `isAutoOpenEligible(e: AutoOpenCandidate, now: number): boolean`
  - `interface ClosePlan { closesAt: string; changed: boolean; refundBetsPlacedAfter: string | null }`
  - `planCloseTime(input: { startsAt: string; currentClosesAt: string; betCount: number; now: number }): ClosePlan`

- [ ] **Step 1: Write the failing test**

Create `frontend/lib/probets/lifecycle.test.mts`:

```ts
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd frontend && npx tsx lib/probets/lifecycle.test.mts`
Expected: FAIL — cannot find module `./lifecycle.js`.

- [ ] **Step 3: Implement**

Create `frontend/lib/probets/lifecycle.ts`:

```ts
// When a market opens by itself, and where its close time belongs.
//
// Pure and time-injected, like schedule.ts: the worker in indexer/ and the
// tests both call these, and neither should depend on the clock.
import { BETTING_CLOSES_BEFORE_KICKOFF_MS, bettingClosesAt } from "./rules";

/** College games open automatically only when a ranked team is playing.
 *  There are ~60 a week; most unranked ones would sit empty and be refunded. */
export const AUTO_OPEN_MAX_RANK = 25;

export interface AutoOpenCandidate {
  league: "nfl" | "ncaaf";
  homeRank: number | null;
  awayRank: number | null;
  startsAt: string;
  state: string;
  completed: boolean;
}

export function isAutoOpenEligible(e: AutoOpenCandidate, now: number): boolean {
  if (e.completed || e.state !== "pre") return false;
  // A market that would be closed the moment it opened is not worth opening.
  if (Date.parse(e.startsAt) - BETTING_CLOSES_BEFORE_KICKOFF_MS <= now) return false;
  if (e.league === "nfl") return true;
  const ranked = (r: number | null) => r !== null && r >= 1 && r <= AUTO_OPEN_MAX_RANK;
  return ranked(e.homeRank) || ranked(e.awayRank);
}

export interface ClosePlan {
  closesAt: string;
  changed: boolean;
  /** When set, every open bet placed after this instant must be refunded:
   *  it landed after the real close, once the game turned out to start
   *  earlier than the market thought. */
  refundBetsPlacedAfter: string | null;
}

/**
 * Re-derive a game market's close from its current kickoff.
 *
 * Earlier is always applied — a market must never stay open past its real
 * close. Later is applied only while nobody has bet: a bettor who staked
 * against a pool that was about to close is entitled to that close.
 */
export function planCloseTime(input: {
  startsAt: string;
  currentClosesAt: string;
  betCount: number;
  now: number;
}): ClosePlan {
  const target = bettingClosesAt(input.startsAt).getTime();
  const current = Date.parse(input.currentClosesAt);

  if (target === current) return { closesAt: input.currentClosesAt, changed: false, refundBetsPlacedAfter: null };

  if (target > current) {
    if (input.betCount > 0) return { closesAt: input.currentClosesAt, changed: false, refundBetsPlacedAfter: null };
    return { closesAt: new Date(target).toISOString(), changed: true, refundBetsPlacedAfter: null };
  }

  // Earlier. If the new close is still ahead, every bet so far was placed
  // before it and stands. If it has already passed, bets after it are late.
  const closesAt = new Date(target).toISOString();
  return { closesAt, changed: true, refundBetsPlacedAfter: target <= input.now ? closesAt : null };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend && npx tsx lib/probets/lifecycle.test.mts`
Expected: `All lifecycle checks passed.`

- [ ] **Step 5: Commit**

```bash
git add frontend/lib/probets/lifecycle.ts frontend/lib/probets/lifecycle.test.mts
git commit -m "PROBETS: auto-open eligibility, and a close time that follows the kickoff"
```

---

### Task 4: Market resolution as a shared, tested module

The resolution logic lives inside `app/api/probets/admin/sync/route.ts` as `decide()`. Move it to a pure module with an injected launch lookup, so the worker uses it and it gets tests.

**Files:**
- Create: `frontend/lib/probets/resolve.ts`
- Create: `frontend/lib/probets/resolve.test.mts`

**Interfaces:**
- Produces:
  - `type LaunchLookup = (token: string) => Promise<{ graduated: boolean; graduated_at: string | null } | null>`
  - `interface ResolveInput { market: { kind: string; subject: Record<string, unknown> | null; closes_at: string; created_at: string }; outcomes: { id: number; label: string; resolver: any }[]; event: { league: string; event_id: string; home_score: number | null; away_score: number | null; completed: boolean } | null; now: number; findLaunch: LaunchLookup }`
  - `interface Resolution { outcomeId: number | null; label: string; source: string }`
  - `resolveMarket(input: ResolveInput): Promise<Resolution | null>`

- [ ] **Step 1: Write the failing test**

Create `frontend/lib/probets/resolve.test.mts`:

```ts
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

console.log("\nHand-settled kinds");
r = await resolveMarket({ ...moneyline(ev(27, 20)), market: { ...moneyline(ev(27, 20)).market, kind: "first_score" } });
check("first_score is never settled automatically", r === null);

if (failures) { console.log(`\n${failures} resolve check(s) failed.`); process.exit(1); }
console.log("\nAll resolve checks passed.");
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd frontend && npx tsx lib/probets/resolve.test.mts`
Expected: FAIL — cannot find module `./resolve.js`.

- [ ] **Step 3: Implement**

Create `frontend/lib/probets/resolve.ts`:

```ts
// What a market's result is, from a source that can be re-read.
//
// Moved out of the old sync route so the PROBETS worker and the tests share
// one implementation. Null means "nothing to do yet" — the common answer, and
// the only safe default: a market is never settled on a guess. Hand-settled
// kinds (first_score, total_touchdowns, custom) always return null here.

export type LaunchLookup = (
  token: string
) => Promise<{ graduated: boolean; graduated_at: string | null } | null>;

export interface ResolveInput {
  market: { kind: string; subject: Record<string, unknown> | null; closes_at: string; created_at: string };
  outcomes: { id: number; label: string; resolver: any }[];
  event: { league: string; event_id: string; home_score: number | null; away_score: number | null; completed: boolean } | null;
  now: number;
  findLaunch: LaunchLookup;
}

export interface Resolution {
  /** Null refunds every stake. */
  outcomeId: number | null;
  label: string;
  source: string;
}

export async function resolveMarket(input: ResolveInput): Promise<Resolution | null> {
  const { market, outcomes, event, now, findLaunch } = input;

  switch (market.kind) {
    case "moneyline": {
      if (!event?.completed) return null;
      const home = Number(event.home_score);
      const away = Number(event.away_score);
      if (event.home_score === null || event.away_score === null || !Number.isFinite(home) || !Number.isFinite(away)) {
        return null;
      }
      // A tie is a real football result, and no moneyline outcome is true in
      // one. Refunding is the only defensible answer: nobody was wrong.
      if (home === away) {
        return { outcomeId: null, label: "tie", source: `espn:${event.league}/${event.event_id} ${away}-${home} (tie)` };
      }
      const side = home > away ? "home" : "away";
      const winner = outcomes.find((o) => o.resolver?.side === side);
      if (!winner) return null; // built without resolvers — an operator's job
      return { outcomeId: winner.id, label: winner.label, source: `espn:${event.league}/${event.event_id} ${away}-${home}` };
    }

    case "token_bonds": {
      const token = String(market.subject?.token ?? "");
      if (!token) return null;
      const yes = outcomes.find((o) => o.resolver?.bonds === true);
      const no = outcomes.find((o) => o.resolver?.bonds === false);
      if (!yes || !no) return null;

      const launch = await findLaunch(token);
      if (launch?.graduated) {
        return { outcomeId: yes.id, label: yes.label, source: `launches:${token} graduated ${launch.graduated_at}` };
      }
      // Not bonded, and the window is over: "no" is now a fact, not a wait.
      const deadline = new Date(String(market.subject?.resolveBy ?? market.closes_at));
      if (now > deadline.getTime()) {
        return { outcomeId: no.id, label: no.label, source: `launches:${token} not graduated by ${deadline.toISOString()}` };
      }
      return null;
    }

    case "next_bond": {
      // First of the listed tokens to graduate AFTER the market opened. A token
      // that had already bonded when the question was asked was never a live
      // answer to it.
      const opened = Date.parse(market.created_at);
      let best: { id: number; label: string; at: number; token: string } | null = null;

      for (const o of outcomes) {
        const token = String(o.resolver?.token ?? "");
        if (!token) continue;
        const launch = await findLaunch(token);
        if (!launch?.graduated || !launch.graduated_at) continue;
        const at = Date.parse(launch.graduated_at);
        if (!Number.isFinite(at) || at <= opened) continue;
        if (!best || at < best.at) best = { id: o.id, label: o.label, at, token };
      }

      if (best) {
        return { outcomeId: best.id, label: best.label, source: `launches:${best.token} graduated ${new Date(best.at).toISOString()}` };
      }
      // Nobody bonded and the window closed — no listed answer was right, so
      // every stake goes back rather than being kept for a non-event.
      if (now > Date.parse(String(market.subject?.resolveBy ?? market.closes_at))) {
        return { outcomeId: null, label: "no token bonded", source: "launches: none graduated in window" };
      }
      return null;
    }

    default:
      return null;
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend && npx tsx lib/probets/resolve.test.mts`
Expected: `All resolve checks passed.`

- [ ] **Step 5: Commit**

```bash
git add frontend/lib/probets/resolve.ts frontend/lib/probets/resolve.test.mts
git commit -m "PROBETS: market resolution as a shared, tested module"
```

---

### Task 5: Database migration for the engine

**Files:**
- Create: `indexer/migrations/2026-10-01-probets-engine.sql`
- Modify: `frontend/lib/probets/types.ts`

**Interfaces:**
- Produces (database):
  - `probets_events` columns: `home_rank int`, `away_rank int`, `line_provider text`, `home_moneyline int`, `away_moneyline int`, `spread numeric`, `over_under numeric`, `line_read_at timestamptz`
  - unique index `probets_markets_one_moneyline_per_event`
  - function `refund_probets_late_bets(p_market_id bigint, p_cutoff timestamptz) returns int`
  - `probets_sync_state` columns: `last_report jsonb`, `feed_failing_since timestamptz`
  - table `probets_alerts (key text primary key, message text not null, sent_at timestamptz not null default now())`
- Produces (TypeScript, in `types.ts`): `WorkerReport`, `MarketLine`, and `MarketView.event.line: MarketLine | null`

- [ ] **Step 1: Write the migration**

Create `indexer/migrations/2026-10-01-probets-engine.sql`:

```sql
-- PROBETS engine: what the worker in indexer/src/probets/ needs.
--
-- See docs/superpowers/specs/2026-10-01-probets-automation-design.md.
-- Safe to re-run: every statement is idempotent.

-- Rankings decide which college games open automatically; the sportsbook
-- line is shown beside the pool odds as a reference and never used to pay.
alter table public.probets_events
  add column if not exists home_rank int,
  add column if not exists away_rank int,
  add column if not exists line_provider text,
  add column if not exists home_moneyline int,
  add column if not exists away_moneyline int,
  add column if not exists spread numeric,
  add column if not exists over_under numeric,
  add column if not exists line_read_at timestamptz;

-- One match-winner market per game. The worker opens them automatically and
-- an operator can still open one by hand; whichever comes second is refused
-- here instead of producing two pools for the same question.
create unique index if not exists probets_markets_one_moneyline_per_event
  on public.probets_markets (event_row_id)
  where kind = 'moneyline' and event_row_id is not null;

-- When a game moves earlier than its market thought, bets placed after the
-- real close are refunded in full. They were placed in good faith, but on a
-- game that was about to start — the same reason betting closes 30 minutes
-- before kickoff in the first place.
create or replace function public.refund_probets_late_bets(
  p_market_id bigint,
  p_cutoff timestamptz
) returns int
language plpgsql
as $$
declare
  v_bet public.probets_bets%rowtype;
  v_count int := 0;
begin
  for v_bet in
    select * from public.probets_bets
     where market_id = p_market_id and status = 'open' and placed_at > p_cutoff
       for update
  loop
    update public.probets_bets
       set status = 'refunded', payout_usd = v_bet.stake_usd, fee_usd = 0, settled_at = now()
     where id = v_bet.id;

    perform public.apply_probets_ledger(
      v_bet.wallet_address, 'USD', v_bet.stake_usd, 'refund', v_bet.id, null, null,
      format('placed after the corrected close of market %s', p_market_id)
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- What the worker last did, for the ops console, and how long the ESPN feed
-- has been failing (null while it works).
alter table public.probets_sync_state
  add column if not exists last_report jsonb,
  add column if not exists feed_failing_since timestamptz;

-- Alerts already sent, so a condition that persists alerts once, not every
-- minute.
create table if not exists public.probets_alerts (
  key text primary key,
  message text not null,
  sent_at timestamptz not null default now()
);
alter table public.probets_alerts disable row level security;
revoke all on public.probets_alerts from anon, authenticated;

notify pgrst, 'reload schema';
```

- [ ] **Step 2: Add the shared types**

In `frontend/lib/probets/types.ts`, add after the `MarketOutcome` interface:

```ts
/** The sportsbook line ESPN publishes for a game. A reference beside the pool
 *  odds; PROBETS never pays from it. */
export interface MarketLine {
  provider: string | null;
  homeMoneyline: number | null;
  awayMoneyline: number | null;
  spread: number | null;
  overUnder: number | null;
  readAt: string | null;
}
```

In the `MarketView` interface, inside the `event: { ... } | null` object type, add after `week: number | null;`:

```ts
    line: MarketLine | null;
```

At the end of the file, add:

```ts
/** One run of the PROBETS worker (indexer/src/probets/worker.ts), as stored in
 *  probets_sync_state.last_report and shown in the ops console. */
export interface WorkerReport {
  ranAt: string;
  scoreboardPulled: boolean;
  reason: string;
  nextDue: string;
  fixturesUpserted: number;
  leaguesFailed: string[];
  marketsOpened: number;
  closeTimesMoved: number;
  lateBetsRefunded: number;
  marketsClosed: number;
  voided: { marketId: number; topShare: number; poolUsd: number }[];
  settled: { marketId: number; outcome: string; source: string }[];
  problems: string[];
}
```

- [ ] **Step 3: Type-check**

Run: `cd frontend && npx tsc --noEmit --incremental false -p .`
Expected: errors only in `app/api/probets/markets/route.ts` saying property `line` is missing in the `event` object. Leave them; Task 9 fills `line`. If any other file errors, fix it before continuing.

- [ ] **Step 4: Apply the migration**

Open the Supabase SQL editor for the project, paste the whole of `indexer/migrations/2026-10-01-probets-engine.sql`, run it.
Expected: "Success. No rows returned."

Then verify with the service role from `indexer/`:

```bash
cd indexer && set -a && . ./.env && set +a && curl -s "$SUPABASE_URL/rest/v1/probets_events?select=home_rank,line_provider&limit=1" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY"
```

Expected: `[{"home_rank":null,"line_provider":null}]` (not an error about unknown columns).

- [ ] **Step 5: Commit**

```bash
git add indexer/migrations/2026-10-01-probets-engine.sql frontend/lib/probets/types.ts
git commit -m "PROBETS: engine migration — rankings, lines, late-bet refunds, worker state, alerts"
```

---

### Task 6: Worker jobs — fixtures, auto-open, close times

**Files:**
- Create: `indexer/src/probets/shared.ts`
- Create: `indexer/src/probets/fixtures.ts`
- Create: `indexer/src/probets/autoOpen.ts`
- Create: `indexer/src/probets/closeTimes.ts`

**Interfaces:**
- Consumes: `decideSync`, `describeNextDue` (schedule), `fetchAllFixtures` (espn), `isAutoOpenEligible`, `planCloseTime` (lifecycle), `bettingClosesAt` (rules); `refund_probets_late_bets` (Task 5)
- Produces:
  - `syncFixtures(db: SupabaseClient, now: number): Promise<FixtureReport>` where `FixtureReport = { scoreboardPulled: boolean; reason: string; nextDue: string; fixturesUpserted: number; leaguesFailed: string[]; problems: string[] }`
  - `autoOpenMarkets(db: SupabaseClient, now: number): Promise<{ opened: number; problems: string[] }>`
  - `syncCloseTimes(db: SupabaseClient, now: number): Promise<{ moved: number; refunded: number; problems: string[] }>`

- [ ] **Step 1: Create the bridge to the shared logic**

Create `indexer/src/probets/shared.ts`:

```ts
// The one place the PROBETS worker reaches into the frontend's PROBETS logic.
//
// These modules are pure (or take their database client as a parameter), and
// they are the single implementation: the bet page, the API routes and this
// worker must never disagree about when betting closes or how a pool is
// divided. The server checks out the whole repository, so the relative path
// holds there exactly as it does locally.
export { bettingClosesAt, checkSkew, MAX_OUTCOME_SHARE } from "../../../frontend/lib/probets/rules.js";
export { decideSync, describeNextDue } from "../../../frontend/lib/probets/schedule.js";
export { fetchAllFixtures } from "../../../frontend/lib/probets/espn.js";
export { isAutoOpenEligible, planCloseTime } from "../../../frontend/lib/probets/lifecycle.js";
export { resolveMarket } from "../../../frontend/lib/probets/resolve.js";
export { settleProbetsMarket } from "../../../frontend/lib/probets/settle.js";
export type { WorkerReport } from "../../../frontend/lib/probets/types.js";
```

- [ ] **Step 2: Fixtures job**

Create `indexer/src/probets/fixtures.ts`:

```ts
// Pass 1: pull the ESPN scoreboard when there is any point, and store it.
//
// The cheap/expensive decision is lib/probets/schedule.ts (poll hard around
// kickoffs, a few times a day otherwise). A failed pull never counts as
// "recently synced" — that would send the job quiet for six hours precisely
// because it was broken — and is recorded as feed_failing_since instead.
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideSync, describeNextDue, fetchAllFixtures } from "./shared.js";

export interface FixtureReport {
  scoreboardPulled: boolean;
  reason: string;
  nextDue: string;
  fixturesUpserted: number;
  leaguesFailed: string[];
  problems: string[];
}

export async function syncFixtures(db: SupabaseClient, now: number): Promise<FixtureReport> {
  const report: FixtureReport = {
    scoreboardPulled: false, reason: "", nextDue: "", fixturesUpserted: 0, leaguesFailed: [], problems: [],
  };

  const [{ data: syncState }, { data: liveEvents }, { data: openMarkets }] = await Promise.all([
    db.from("probets_sync_state").select("last_fixture_sync_at, feed_failing_since").eq("id", 1).maybeSingle(),
    db.from("probets_events").select("starts_at").eq("completed", false),
    db.from("probets_markets").select("closes_at").eq("status", "open"),
  ]);

  const decision = decideSync({
    now,
    upcomingKickoffs: (liveEvents ?? []).map((e: any) => Date.parse(e.starts_at)),
    openMarketCloses: (openMarkets ?? []).map((m: any) => Date.parse(m.closes_at)),
    lastFixtureSyncAt: syncState?.last_fixture_sync_at ? Date.parse(syncState.last_fixture_sync_at) : null,
  });
  report.reason = decision.reason;
  report.nextDue = describeNextDue(decision.nextDueAt, now);
  if (!decision.fetchScoreboard) return report;

  report.scoreboardPulled = true;
  const stamp = new Date(now).toISOString();
  const markFailing = () =>
    db.from("probets_sync_state").upsert(
      { id: 1, feed_failing_since: syncState?.feed_failing_since ?? stamp },
      { onConflict: "id" }
    );

  try {
    const { events, failed } = await fetchAllFixtures();
    report.leaguesFailed = failed;

    const base = (e: (typeof events)[number]) => ({
      league: e.league, event_id: e.eventId, name: e.name, short_name: e.shortName, starts_at: e.startsAt,
      season_year: e.seasonYear, season_type: e.seasonType, week: e.week,
      home_team: e.homeTeam, home_abbr: e.homeAbbr, home_logo: e.homeLogo,
      away_team: e.awayTeam, away_abbr: e.awayAbbr, away_logo: e.awayLogo,
      home_score: e.homeScore, away_score: e.awayScore, state: e.state, completed: e.completed,
      home_rank: e.homeRank, away_rank: e.awayRank, synced_at: stamp,
    });

    // Two batches with the same columns each: a game whose line disappears
    // (ESPN drops it once play starts) keeps the last line it had, instead of
    // being overwritten with nulls.
    const withLine = events.filter((e) => e.line).map((e) => ({
      ...base(e),
      line_provider: e.line!.provider, home_moneyline: e.line!.homeMoneyline, away_moneyline: e.line!.awayMoneyline,
      spread: e.line!.spread, over_under: e.line!.overUnder, line_read_at: stamp,
    }));
    const withoutLine = events.filter((e) => !e.line).map(base);

    for (const rows of [withLine, withoutLine]) {
      if (!rows.length) continue;
      const { error } = await db.from("probets_events").upsert(rows, { onConflict: "league,event_id" });
      if (error) report.problems.push(`Fixture upsert: ${error.message}`);
      else report.fixturesUpserted += rows.length;
    }

    if (failed.length >= 2) await markFailing();
    else {
      await db.from("probets_sync_state").upsert(
        { id: 1, last_fixture_sync_at: stamp, feed_failing_since: null },
        { onConflict: "id" }
      );
    }
  } catch (err: any) {
    report.problems.push(`Scoreboard: ${err?.message ?? "unavailable"}`);
    await markFailing();
  }
  return report;
}
```

- [ ] **Step 3: Auto-open job**

Create `indexer/src/probets/autoOpen.ts`:

```ts
// Open a match-winner market for every eligible game that has none.
//
// Eligibility is lib/probets/lifecycle.ts (every NFL game, ranked college
// games). The unique index probets_markets_one_moneyline_per_event makes this
// safe to run every tick and alongside an operator opening one by hand: the
// second insert is refused, and that refusal is not an error here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { bettingClosesAt, isAutoOpenEligible } from "./shared.js";

const UNIQUE_VIOLATION = "23505";

export async function autoOpenMarkets(db: SupabaseClient, now: number): Promise<{ opened: number; problems: string[] }> {
  const problems: string[] = [];

  const { data: events, error } = await db
    .from("probets_events")
    .select("id, league, home_team, away_team, home_rank, away_rank, starts_at, state, completed")
    .eq("completed", false)
    .eq("state", "pre")
    .gt("starts_at", new Date(now).toISOString());
  if (error) return { opened: 0, problems: [`Auto-open: ${error.message}`] };

  const { data: existing, error: existingError } = await db
    .from("probets_markets")
    .select("event_row_id")
    .eq("kind", "moneyline")
    .not("event_row_id", "is", null);
  if (existingError) return { opened: 0, problems: [`Auto-open: ${existingError.message}`] };
  const taken = new Set((existing ?? []).map((m: any) => Number(m.event_row_id)));

  let opened = 0;
  for (const e of events ?? []) {
    if (taken.has(Number(e.id))) continue;
    if (!isAutoOpenEligible(
      { league: e.league, homeRank: e.home_rank, awayRank: e.away_rank, startsAt: e.starts_at, state: e.state, completed: e.completed },
      now
    )) continue;

    const { data: market, error: marketError } = await db
      .from("probets_markets")
      .insert({
        event_row_id: e.id,
        kind: "moneyline",
        // Same wording as a market opened from the console.
        question: `${e.away_team} at ${e.home_team} — who wins?`,
        subject: null,
        closes_at: bettingClosesAt(e.starts_at).toISOString(),
        created_by: "auto",
      })
      .select("id")
      .single();
    if (marketError) {
      if (marketError.code !== UNIQUE_VIOLATION) problems.push(`Auto-open event ${e.id}: ${marketError.message}`);
      continue;
    }

    const { error: outcomeError } = await db.from("probets_outcomes").insert([
      { market_id: market.id, label: e.away_team, resolver: { side: "away" }, sort_order: 0 },
      { market_id: market.id, label: e.home_team, resolver: { side: "home" }, sort_order: 1 },
    ]);
    if (outcomeError) {
      // A market with no outcomes cannot be bet on or settled. It has no bets
      // yet, so removing it is safe; the next tick tries again.
      await db.from("probets_markets").delete().eq("id", market.id);
      problems.push(`Auto-open event ${e.id} outcomes: ${outcomeError.message}`);
      continue;
    }
    opened += 1;
  }
  return { opened, problems };
}
```

- [ ] **Step 4: Close-time job**

Create `indexer/src/probets/closeTimes.ts`:

```ts
// Keep every open game market's close at kickoff minus 30 minutes as ESPN
// moves kickoffs. The rule — earlier always, later only with no bets, refund
// what landed after a close that turned out to have passed — is
// lib/probets/lifecycle.ts; this file only applies it.
import type { SupabaseClient } from "@supabase/supabase-js";
import { planCloseTime } from "./shared.js";

export async function syncCloseTimes(
  db: SupabaseClient,
  now: number
): Promise<{ moved: number; refunded: number; problems: string[] }> {
  const problems: string[] = [];

  const { data: markets, error } = await db
    .from("probets_markets")
    .select("id, closes_at, probets_events ( starts_at )")
    .eq("status", "open")
    .not("event_row_id", "is", null);
  if (error) return { moved: 0, refunded: 0, problems: [`Close times: ${error.message}`] };
  if (!markets?.length) return { moved: 0, refunded: 0, problems };

  const { data: pools, error: poolError } = await db
    .from("probets_market_pools")
    .select("market_id, bet_count")
    .in("market_id", markets.map((m: any) => m.id));
  if (poolError) return { moved: 0, refunded: 0, problems: [`Close times: ${poolError.message}`] };

  const betCount = new Map<number, number>();
  for (const p of pools ?? []) betCount.set(p.market_id, (betCount.get(p.market_id) ?? 0) + Number(p.bet_count));

  let moved = 0;
  let refunded = 0;
  for (const m of markets as any[]) {
    const ev = Array.isArray(m.probets_events) ? m.probets_events[0] : m.probets_events;
    if (!ev?.starts_at) continue;

    const plan = planCloseTime({ startsAt: ev.starts_at, currentClosesAt: m.closes_at, betCount: betCount.get(m.id) ?? 0, now });
    if (!plan.changed) continue;

    // Close first, refund second: once closes_at is corrected,
    // place_probets_bet refuses anything new, so nothing can slip in between.
    const { error: updateError } = await db.from("probets_markets").update({ closes_at: plan.closesAt }).eq("id", m.id);
    if (updateError) {
      problems.push(`Market ${m.id} close time: ${updateError.message}`);
      continue;
    }
    moved += 1;

    if (plan.refundBetsPlacedAfter) {
      const { data, error: refundError } = await db.rpc("refund_probets_late_bets", {
        p_market_id: m.id,
        p_cutoff: plan.refundBetsPlacedAfter,
      });
      if (refundError) problems.push(`Market ${m.id} late-bet refund: ${refundError.message}`);
      else refunded += Number(data ?? 0);
    }
  }
  return { moved, refunded, problems };
}
```

- [ ] **Step 5: Smoke-check that the modules load**

Run:

```bash
cd indexer && npx tsx -e "import('./src/probets/fixtures.ts').then(m => console.log(typeof m.syncFixtures)); import('./src/probets/autoOpen.ts').then(m => console.log(typeof m.autoOpenMarkets)); import('./src/probets/closeTimes.ts').then(m => console.log(typeof m.syncCloseTimes))"
```

Expected: `function` three times.

- [ ] **Step 6: Commit**

```bash
git add indexer/src/probets/shared.ts indexer/src/probets/fixtures.ts indexer/src/probets/autoOpen.ts indexer/src/probets/closeTimes.ts
git commit -m "PROBETS worker: fixtures, automatic market opening, close times that follow kickoff"
```

---

### Task 7: Worker jobs — close, void, settle, alerts; and the worker itself

**Files:**
- Create: `indexer/src/probets/closeAndVoid.ts`
- Create: `indexer/src/probets/settleJob.ts`
- Create: `indexer/src/probets/alerts.ts`
- Create: `indexer/src/probets/watchdog.ts`
- Create: `indexer/src/probets/worker.ts`
- Modify: `indexer/package.json`

**Interfaces:**
- Consumes: Task 6 jobs; `checkSkew`, `MAX_OUTCOME_SHARE`, `resolveMarket`, `settleProbetsMarket`, `WorkerReport` from `./shared.js`
- Produces:
  - `closeAndVoid(db, now): Promise<{ closed: number; voided: WorkerReport["voided"]; problems: string[] }>`
  - `settleMarkets(db, now, kinds?: string[]): Promise<{ settled: WorkerReport["settled"]; problems: string[] }>`
  - `alertOnce(db, key: string, message: string): Promise<void>`
  - `watchdog(db, now, problems: string[]): Promise<void>`
  - CLI: `npx tsx src/probets/worker.ts` (runs forever), `--once` (one tick, prints the report, exits)

- [ ] **Step 1: Close and void**

Create `indexer/src/probets/closeAndVoid.ts`:

```ts
// Pass 2: close what has passed its close time, and void what nobody took
// both sides of. place_probets_bet already refuses late bets on its own; this
// keeps the status honest on screen and applies the skew rule at the one
// moment it is meant to apply — on the final pool.
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkSkew, MAX_OUTCOME_SHARE, settleProbetsMarket, type WorkerReport } from "./shared.js";

export async function closeAndVoid(
  db: SupabaseClient,
  now: number
): Promise<{ closed: number; voided: WorkerReport["voided"]; problems: string[] }> {
  const problems: string[] = [];
  const voided: WorkerReport["voided"] = [];

  const { data, error } = await db
    .from("probets_markets")
    .update({ status: "closed" })
    .eq("status", "open")
    .lte("closes_at", new Date(now).toISOString())
    .select("id");
  if (error) return { closed: 0, voided, problems: [`Close: ${error.message}`] };

  for (const m of data ?? []) {
    const { data: pools, error: poolError } = await db
      .from("probets_market_pools")
      .select("label, stake_usd")
      .eq("market_id", m.id);
    if (poolError) {
      problems.push(`Market ${m.id}: ${poolError.message}`);
      continue;
    }
    const skew = checkSkew((pools ?? []).map((p: any) => ({ label: p.label, stakeUsd: Number(p.stake_usd) })));
    if (!skew.skewed) continue;

    const source =
      `auto-void: ${skew.topLabel} held ${(skew.topShare! * 100).toFixed(1)}% of a ` +
      `$${skew.poolUsd.toFixed(2)} pool at close, over the ${MAX_OUTCOME_SHARE * 100}% limit`;
    const result = await settleProbetsMarket(db, m.id, null, source);
    if (!result.ok) {
      problems.push(`Market ${m.id} void failed: ${result.error}`);
      continue;
    }
    voided.push({ marketId: m.id, topShare: skew.topShare!, poolUsd: skew.poolUsd });
  }
  return { closed: data?.length ?? 0, voided, problems };
}
```

- [ ] **Step 2: Settle**

Create `indexer/src/probets/settleJob.ts`:

```ts
// Pass 3: settle everything a re-readable source can answer.
//
// Run every minute for all kinds, and every ten seconds for the bond kinds
// alone — the indexer writes launches.graduated itself, so a bond market can
// settle seconds after the token graduates rather than on the next minute.
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveMarket, settleProbetsMarket, type WorkerReport } from "./shared.js";

export async function settleMarkets(
  db: SupabaseClient,
  now: number,
  kinds?: string[]
): Promise<{ settled: WorkerReport["settled"]; problems: string[] }> {
  const problems: string[] = [];
  const settled: WorkerReport["settled"] = [];

  let query = db
    .from("probets_markets")
    .select(
      `id, kind, question, subject, closes_at, status, created_at,
       probets_events ( league, event_id, home_score, away_score, state, completed ),
       probets_outcomes ( id, label, resolver )`
    )
    .in("status", ["open", "closed"]);
  if (kinds?.length) query = query.in("kind", kinds);

  const { data: pending, error } = await query;
  if (error) return { settled, problems: [`Load markets: ${error.message}`] };

  const findLaunch = async (token: string) => {
    const { data } = await db
      .from("launches")
      .select("graduated, graduated_at")
      .ilike("token_address", token)
      .maybeSingle();
    return (data as { graduated: boolean; graduated_at: string | null } | null) ?? null;
  };

  for (const m of (pending ?? []) as any[]) {
    const event = Array.isArray(m.probets_events) ? m.probets_events[0] : m.probets_events;
    try {
      const resolution = await resolveMarket({
        market: { kind: m.kind, subject: m.subject, closes_at: m.closes_at, created_at: m.created_at },
        outcomes: m.probets_outcomes ?? [],
        event: event ?? null,
        now,
        findLaunch,
      });
      if (!resolution) continue;

      const result = await settleProbetsMarket(db, m.id, resolution.outcomeId, resolution.source);
      if (!result.ok) {
        problems.push(`Market ${m.id}: ${result.error}`);
        continue;
      }
      settled.push({
        marketId: m.id,
        outcome: resolution.outcomeId === null ? "voided" : resolution.label,
        source: resolution.source,
      });
    } catch (err: any) {
      problems.push(`Market ${m.id}: ${err?.message ?? "settlement failed"}`);
    }
  }
  return { settled, problems };
}
```

- [ ] **Step 3: Alerts**

Create `indexer/src/probets/alerts.ts`:

```ts
// Telegram alerts, each sent once per key.
//
// The key is recorded in probets_alerts before the message goes out, so a
// condition that lasts for hours alerts once instead of every minute. Unset
// PROBETS_ALERT_CHAT_ID means alerts are logged only — never sent somewhere
// by default.
import type { SupabaseClient } from "@supabase/supabase-js";

const UNIQUE_VIOLATION = "23505";

export async function alertOnce(db: SupabaseClient, key: string, message: string): Promise<void> {
  const { error } = await db.from("probets_alerts").insert({ key, message });
  if (error) {
    if (error.code !== UNIQUE_VIOLATION) console.error(`[probets] alert bookkeeping failed: ${error.message}`);
    return;
  }

  console.warn(`[probets] ALERT ${message}`);
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.PROBETS_ALERT_CHAT_ID;
  if (!token || !chatId) return;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }),
    });
    if (!res.ok) console.error(`[probets] Telegram returned ${res.status}`);
  } catch (err: any) {
    console.error(`[probets] Telegram unreachable: ${err?.message}`);
  }
}
```

- [ ] **Step 4: Watchdog**

Create `indexer/src/probets/watchdog.ts`:

```ts
// The conditions an operator must hear about, because the worker cannot fix
// them itself: a match nobody could settle, a feed that stopped answering,
// and anything a pass reported as a problem.
import type { SupabaseClient } from "@supabase/supabase-js";
import { alertOnce } from "./alerts.js";

const UNSETTLED_AFTER_KICKOFF_MS = 8 * 60 * 60 * 1000;
const FEED_FAILING_ALERT_MS = 2 * 60 * 60 * 1000;

export async function watchdog(db: SupabaseClient, now: number, problems: string[]): Promise<void> {
  const cutoff = new Date(now - UNSETTLED_AFTER_KICKOFF_MS).toISOString();
  const { data: stuck } = await db
    .from("probets_markets")
    .select("id, question, probets_events!inner ( starts_at )")
    .eq("kind", "moneyline")
    .in("status", ["open", "closed"])
    .lt("probets_events.starts_at", cutoff);
  for (const m of (stuck ?? []) as any[]) {
    await alertOnce(db, `unsettled:${m.id}`,
      `PROBETS: market ${m.id} ("${m.question}") is still unsettled 8 hours after kickoff. Settle it from the console.`);
  }

  const { data: state } = await db.from("probets_sync_state").select("feed_failing_since").eq("id", 1).maybeSingle();
  if (state?.feed_failing_since && now - Date.parse(state.feed_failing_since) > FEED_FAILING_ALERT_MS) {
    await alertOnce(db, `feed:${state.feed_failing_since}`,
      `PROBETS: the ESPN scoreboard has been failing since ${state.feed_failing_since}. Nothing settles until it is back.`);
  }

  // A problem that repeats every tick alerts once a day, not once a minute.
  const day = new Date(now).toISOString().slice(0, 10);
  for (const p of problems) await alertOnce(db, `problem:${day}:${p}`, `PROBETS: ${p}`);
}
```

- [ ] **Step 5: The worker**

Create `indexer/src/probets/worker.ts`:

```ts
// The PROBETS worker. Runs as its own PM2 process, hoodxchange-probets.
//
// Every minute: fixtures, close times, auto-open, close and void, settle,
// watchdog — in that order, so a market is closed on its corrected time and
// a game that just finished settles in the same tick. Every ten seconds: the
// bond kinds alone. One mutex covers both, so two passes can never try to
// settle the same market at once.
//
//   npx tsx src/probets/worker.ts           run forever
//   npx tsx src/probets/worker.ts --once    one tick, print the report, exit
import "dotenv/config";
import { supabase } from "../lib/supabase.js";
import { syncFixtures } from "./fixtures.js";
import { autoOpenMarkets } from "./autoOpen.js";
import { syncCloseTimes } from "./closeTimes.js";
import { closeAndVoid } from "./closeAndVoid.js";
import { settleMarkets } from "./settleJob.js";
import { watchdog } from "./watchdog.js";
import type { WorkerReport } from "./shared.js";

const TICK_MS = 60_000;
const BOND_TICK_MS = 10_000;
const BOND_KINDS = ["token_bonds", "next_bond"];

let busy = false;

async function tick(): Promise<WorkerReport> {
  const now = Date.now();
  const fixtures = await syncFixtures(supabase, now);
  const closes = await syncCloseTimes(supabase, now);
  const opened = await autoOpenMarkets(supabase, now);
  const closed = await closeAndVoid(supabase, now);
  const settled = await settleMarkets(supabase, now);

  const report: WorkerReport = {
    ranAt: new Date(now).toISOString(),
    scoreboardPulled: fixtures.scoreboardPulled,
    reason: fixtures.reason,
    nextDue: fixtures.nextDue,
    fixturesUpserted: fixtures.fixturesUpserted,
    leaguesFailed: fixtures.leaguesFailed,
    marketsOpened: opened.opened,
    closeTimesMoved: closes.moved,
    lateBetsRefunded: closes.refunded,
    marketsClosed: closed.closed,
    voided: closed.voided,
    settled: settled.settled,
    problems: [...fixtures.problems, ...closes.problems, ...opened.problems, ...closed.problems, ...settled.problems],
  };

  await watchdog(supabase, now, report.problems);
  await supabase.from("probets_sync_state").upsert(
    {
      id: 1,
      last_run_at: report.ranAt,
      last_reason: `${report.reason}${report.scoreboardPulled ? " (pulled)" : ""}`,
      last_report: report,
    },
    { onConflict: "id" }
  );
  return report;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (busy) return undefined;
  busy = true;
  try {
    return await fn();
  } catch (err: any) {
    console.error(`[probets] tick failed: ${err?.stack ?? err}`);
    return undefined;
  } finally {
    busy = false;
  }
}

if (process.argv.includes("--once")) {
  const report = await tick();
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log("[probets] worker started");
await guarded(tick);
setInterval(() => void guarded(tick), TICK_MS);
setInterval(() => void guarded(async () => {
  const { settled, problems } = await settleMarkets(supabase, Date.now(), BOND_KINDS);
  for (const s of settled) console.log(`[probets] settled market ${s.marketId} → ${s.outcome} (${s.source})`);
  for (const p of problems) console.error(`[probets] ${p}`);
}), BOND_TICK_MS);
```

- [ ] **Step 6: Package scripts**

In `indexer/package.json`, replace:

```json
    "bot:dev": "tsx watch src/telegramBot.ts"
```

with:

```json
    "bot:dev": "tsx watch src/telegramBot.ts",
    "probets": "tsx src/probets/worker.ts",
    "test:probets": "cd ../frontend && tsx lib/probets/odds.test.mts && tsx lib/probets/rules.test.mts && tsx lib/probets/schedule.test.mts && tsx lib/probets/espn.test.mts && tsx lib/probets/lifecycle.test.mts && tsx lib/probets/resolve.test.mts"
```

- [ ] **Step 7: Run every PROBETS test**

Run: `cd indexer && npm run test:probets`
Expected: six `All … checks passed.` lines, exit code 0.

- [ ] **Step 8: Run one real tick**

This writes to the production database and opens real markets for every eligible game. PROBETS is admin-only (`PROBETS_PUBLIC` unset), so only operators can see or bet on them; this is the intended first state from the rollout.

Run: `cd indexer && npx tsx src/probets/worker.ts --once`
Expected: a JSON report with `"scoreboardPulled": true` (the scoreboard has not been pulled by the worker yet), `"fixturesUpserted"` around 30, `"marketsOpened"` > 0 when NFL games are within the ESPN window, and `"problems": []`.

Verify the markets:

```bash
cd indexer && set -a && . ./.env && set +a && curl -s "$SUPABASE_URL/rest/v1/probets_markets?select=id,question,closes_at,created_by&created_by=eq.auto&limit=5" -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY"
```

Expected: rows like `"question":"Pittsburgh Steelers at Cleveland Browns — who wins?"`, each `closes_at` 30 minutes before that game's kickoff.

Run `--once` a second time.
Expected: `"marketsOpened": 0` — the unique index and the taken-set make it idempotent.

- [ ] **Step 9: Commit**

```bash
git add indexer/src/probets/closeAndVoid.ts indexer/src/probets/settleJob.ts indexer/src/probets/alerts.ts indexer/src/probets/watchdog.ts indexer/src/probets/worker.ts indexer/package.json
git commit -m "PROBETS worker: close, void, settle, alerts, and the worker loop"
```

---

### Task 8: Retire the web cron; the console shows the worker's status

**Files:**
- Replace: `frontend/app/api/probets/admin/sync/route.ts`
- Modify: `frontend/app/[chain]/bet/admin/page.tsx` (the `SyncPanel` function)
- Delete: `scripts/probets-sync.sh`

**Interfaces:**
- Consumes: `probets_sync_state.last_report` (Task 7), `WorkerReport` (Task 5)
- Produces: `POST /api/probets/admin/sync` → `{ lastRunAt: string | null; lastReason: string | null; feedFailingSince: string | null; report: WorkerReport | null }` (admin signature required)

- [ ] **Step 1: Replace the route**

Overwrite `frontend/app/api/probets/admin/sync/route.ts` with:

```ts
// What the PROBETS worker last did. Read-only.
//
// Syncing and settling used to run here, on a web cron with a shared secret.
// They now run in the worker (indexer/src/probets/worker.ts, PM2 process
// hoodxchange-probets), which records each run in probets_sync_state. This
// route only reports that record to the ops console.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb } from "@/lib/probets/db";
import type { WorkerReport } from "@/lib/probets/types";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  if (!(await verifyAdmin(body?.wallet, body?.signature, body?.timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const { data, error } = await probetsDb
    .from("probets_sync_state")
    .select("last_run_at, last_reason, last_report, feed_failing_since")
    .eq("id", 1)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    lastRunAt: data?.last_run_at ?? null,
    lastReason: data?.last_reason ?? null,
    feedFailingSince: data?.feed_failing_since ?? null,
    report: (data?.last_report as WorkerReport | null) ?? null,
  });
}
```

- [ ] **Step 2: Rewrite `SyncPanel`**

In `frontend/app/[chain]/bet/admin/page.tsx`, replace the whole `function SyncPanel({ auth }: { auth: Auth }) { ... }` (from its declaration through its closing brace) with:

```tsx
function SyncPanel({ auth }: { auth: Auth }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{
    lastRunAt: string | null;
    lastReason: string | null;
    feedFailingSince: string | null;
    report: WorkerReport | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      setStatus(await post("/api/probets/admin/sync", auth));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
    // auth changes only when the operator re-signs; refreshing then is right.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth]);

  // The worker ticks every minute. Five minutes of silence means it is not
  // running, which the operator needs to see before anything else here.
  const stale = status?.lastRunAt ? Date.now() - Date.parse(status.lastRunAt) > 5 * 60_000 : true;
  const report = status?.report ?? null;

  return (
    <section className="rounded-panel border p-4 space-y-2" style={panelStyle}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-black uppercase tracking-wide text-white">Worker</h2>
          <p className="text-[11px]" style={{ color: PB.ink }}>
            Fixtures, automatic markets, close times and settlement run in the PROBETS worker (PM2 process
            hoodxchange-probets), every minute. This shows its last run.
          </p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={busy}
          className="px-4 py-2 rounded-full text-sm font-black uppercase shrink-0 disabled:opacity-40"
          style={{ background: PB.orange, color: PB.navyDeep }}
        >
          {busy ? "Loading…" : "Refresh"}
        </button>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}
      {status && stale && (
        <p className="text-xs text-amber-400">
          {status.lastRunAt
            ? `The worker last ran ${new Date(status.lastRunAt).toLocaleString()} — it looks stopped. Check pm2 status.`
            : "The worker has never run. Start it with pm2 (see docs/probets-worker.md)."}
        </p>
      )}
      {status?.feedFailingSince && (
        <p className="text-xs text-amber-400">
          The ESPN scoreboard has been failing since {new Date(status.feedFailingSince).toLocaleString()}.
        </p>
      )}
      {report && (
        <div className="text-xs space-y-1" style={{ color: PB.ink }}>
          <div style={{ color: PB.gold }}>
            {new Date(report.ranAt).toLocaleTimeString()} — {report.scoreboardPulled ? "pulled the scoreboard" : "skipped the scoreboard"}:{" "}
            {report.reason}. Next real work {report.nextDue}.
          </div>
          <div>
            {report.fixturesUpserted} fixtures refreshed · {report.marketsOpened} opened · {report.closeTimesMoved} close
            times moved · {report.lateBetsRefunded} late bets refunded · {report.marketsClosed} closed ·{" "}
            {report.settled.length} settled · {report.voided.length} voided
          </div>
          {report.voided.map((v) => (
            <div key={v.marketId} className="text-amber-400">
              Market {v.marketId} voided — one side held {(v.topShare * 100).toFixed(1)}% of a ${v.poolUsd.toFixed(2)} pot.
              Every stake refunded.
            </div>
          ))}
          {report.settled.map((s) => (
            <div key={s.marketId} className="text-white">
              Market {s.marketId} → {s.outcome} <span style={{ color: PB.ink }}>({s.source})</span>
            </div>
          ))}
          {report.leaguesFailed.length > 0 && (
            <div className="text-amber-400">Feed unavailable for: {report.leaguesFailed.join(", ")}</div>
          )}
          {report.problems.map((p, i) => (
            <div key={i} className="text-red-400">{p}</div>
          ))}
        </div>
      )}
    </section>
  );
}
```

At the top of the same file, add `WorkerReport` to the types import. If the file has `import { ... } from "@/lib/probets/types";`, add `WorkerReport` inside the braces; otherwise add the line:

```ts
import type { WorkerReport } from "@/lib/probets/types";
```

Ensure `useEffect` is in the `react` import (it already imports `useEffect, useMemo, useRef, useState`).

- [ ] **Step 3: Delete the cron script**

```bash
git rm scripts/probets-sync.sh
```

- [ ] **Step 4: Type-check**

Run: `cd frontend && npx tsc --noEmit --incremental false -p .`
Expected: only the `line` errors from Task 5 in `app/api/probets/markets/route.ts` (fixed in Task 9). Nothing in `bet/admin/page.tsx` or `admin/sync/route.ts`.

- [ ] **Step 5: Commit**

```bash
git add frontend/app/api/probets/admin/sync/route.ts "frontend/app/[chain]/bet/admin/page.tsx"
git commit -m "PROBETS: retire the web cron; the console shows the worker's last run"
```

---

### Task 9: Show the sportsbook line beside the pool odds

**Files:**
- Modify: `frontend/app/api/probets/markets/route.ts`
- Modify: `frontend/components/probets/MarketCard.tsx`

**Interfaces:**
- Consumes: `probets_events` line columns (Task 5), `MarketLine` (Task 5), `fmtAmerican` from `@/lib/probets/theme`

- [ ] **Step 1: Select and return the line**

In `frontend/app/api/probets/markets/route.ts`, replace:

```ts
       probets_events ( league, event_id, name, short_name, starts_at, home_team, away_team,
                        home_abbr, away_abbr, home_score, away_score, state, completed, week )`
```

with:

```ts
       probets_events ( league, event_id, name, short_name, starts_at, home_team, away_team,
                        home_abbr, away_abbr, home_score, away_score, state, completed, week,
                        line_provider, home_moneyline, away_moneyline, spread, over_under, line_read_at )`
```

and replace:

```ts
            completed: ev.completed,
            week: ev.week,
          }
```

with:

```ts
            completed: ev.completed,
            week: ev.week,
            line:
              ev.home_moneyline === null && ev.away_moneyline === null
                ? null
                : {
                    provider: ev.line_provider,
                    homeMoneyline: ev.home_moneyline,
                    awayMoneyline: ev.away_moneyline,
                    spread: ev.spread === null ? null : Number(ev.spread),
                    overUnder: ev.over_under === null ? null : Number(ev.over_under),
                    readAt: ev.line_read_at,
                  },
          }
```

- [ ] **Step 2: Show it on the card**

In `frontend/components/probets/MarketCard.tsx`, inside the outcome button, replace:

```tsx
              <div className="text-[11px]" style={{ color: PB.ink }}>
                {fmtUsd(o.stakeUsd, 0)} from {o.betCount} {o.betCount === 1 ? "bet" : "bets"}
              </div>
            </button>
```

with:

```tsx
              <div className="text-[11px]" style={{ color: PB.ink }}>
                {fmtUsd(o.stakeUsd, 0)} from {o.betCount} {o.betCount === 1 ? "bet" : "bets"}
              </div>
              {bookLine(o.resolver) !== null && (
                <div className="text-[11px]" style={{ color: PB.ink }}>
                  Book {fmtAmerican(bookLine(o.resolver))}
                </div>
              )}
            </button>
```

Directly after the closing `</div>` of the outcomes grid (the `<div className="grid gap-2" ...>` block), add:

```tsx
      {market.event?.line && (
        // A reference only. PROBETS pays from its own pool, so this says where
        // the line came from and nothing more — no sportsbook branding or links.
        <p className="text-[10px]" style={{ color: PB.ink }}>
          Book line via ESPN{market.event.line.provider ? ` (${market.event.line.provider})` : ""}, for comparison —
          PROBETS pays from the pool above.
        </p>
      )}
```

Inside the `MarketCard` component body, before its `return`, add:

```tsx
  // The sportsbook's moneyline for an outcome, by the side its resolver names.
  const bookLine = (resolver: Record<string, unknown> | null): number | null => {
    const line = market.event?.line;
    if (!line || !resolver) return null;
    if (resolver.side === "home") return line.homeMoneyline;
    if (resolver.side === "away") return line.awayMoneyline;
    return null;
  };
```

Make sure `fmtAmerican` is imported from `@/lib/probets/theme` (add it to the existing import from that module if missing).

- [ ] **Step 3: Type-check**

Run: `cd frontend && npx tsc --noEmit --incremental false -p .`
Expected: exit code 0, no output.

- [ ] **Step 4: See it**

Start the dev server (`hoodxchange-frontend` in `.claude/launch.json`), sign in with an admin wallet, open `/4663/bet`.
Expected: each NFL card shows "Book −290" / "Book +235"-style lines under the outcomes and the "Book line via ESPN (DraftKings), for comparison" caption; a game with no published line shows neither.

- [ ] **Step 5: Commit**

```bash
git add frontend/app/api/probets/markets/route.ts frontend/components/probets/MarketCard.tsx
git commit -m "PROBETS: show the sportsbook line beside the pool odds, as a reference"
```

---

### Task 10: Runbook, and switch production over

**Files:**
- Create: `docs/probets-worker.md`

- [ ] **Step 1: Write the runbook**

Create `docs/probets-worker.md`:

````markdown
# PROBETS worker — operations

The worker (`indexer/src/probets/worker.ts`) runs PROBETS without anyone
watching it: it pulls fixtures, opens markets for every NFL game and every
ranked college game, keeps each market's close at kickoff minus 30 minutes,
closes, voids and settles. It replaced the old web cron
(`scripts/probets-sync.sh`).

## Requirements

- The whole repository checked out on the server: the worker imports the
  PROBETS rules from `frontend/lib/probets/`.
- `indexer/.env` with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (already
  there for the indexer).
- Optional, for alerts: `TELEGRAM_BOT_TOKEN` (already there for the bot) and
  `PROBETS_ALERT_CHAT_ID`, the chat that receives them. Without the chat id,
  alerts are only logged.
- The migration `indexer/migrations/2026-10-01-probets-engine.sql` applied.

## Start

```bash
cd ~/hoodxchange/indexer && pm2 start npm --name hoodxchange-probets -- run probets && pm2 save
```

## Check

```bash
pm2 logs hoodxchange-probets --lines 50
```

The ops console (`/4663/bet/admin` → Worker) shows the last run. It warns if
the worker has been silent for five minutes.

One manual tick, printing what it did:

```bash
cd ~/hoodxchange/indexer && npx tsx src/probets/worker.ts --once
```

## Deploy a change

```bash
cd ~/hoodxchange && git pull && pm2 restart hoodxchange-probets
```

## Remove the old cron

```bash
crontab -l | grep -v probets-sync | crontab -
```

`PROBETS_CRON_SECRET` is no longer used; delete it from
`frontend/.env.local`.

## Alerts

Each is sent once per occurrence:
- a match still unsettled 8 hours after kickoff — settle it from the console;
- the ESPN feed failing for more than 2 hours;
- any problem a pass reports, at most once a day per distinct message.
````

- [ ] **Step 2: Commit and push**

```bash
git add docs/probets-worker.md
git commit -m "PROBETS: worker runbook"
git push origin main
```

- [ ] **Step 3: Production switch (operator, on the VPS)**

Run, in order:

```bash
cd ~/hoodxchange && git pull
```

```bash
cd ~/hoodxchange/frontend && npm run build && pm2 restart hoodxchange
```

```bash
cd ~/hoodxchange/indexer && pm2 start npm --name hoodxchange-probets -- run probets && pm2 save
```

```bash
crontab -l | grep -v probets-sync | crontab -
```

Expected: `pm2 logs hoodxchange-probets` shows `[probets] worker started` and no `tick failed`; the console's Worker panel shows a run within the last minute.

- [ ] **Step 4: Confirm in the console**

Open `/4663/bet/admin` with an admin wallet.
Expected: Worker panel shows the last run under a minute ago, no stale warning; the market list shows the automatically opened NFL games.
