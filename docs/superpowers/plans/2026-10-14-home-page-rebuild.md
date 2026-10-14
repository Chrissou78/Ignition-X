# Home Page Rebuild Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the Ignition X home page (`frontend/app/[chain]/page.tsx`) as a hybrid app-first page that presents every launch feature (pairs, fee routing, creator tax, snipe protection, whitelist, stealth) and gives the board real filters.

**Architecture:** Pure logic (board filtering and query-string state, spotlight picks, trade mapping, fee-routing numbers) lives in small tested modules under `frontend/lib/home/`. Presentational components live under `frontend/components/home/`. Data comes from the launch list the page already loads, one direct PostgREST query for recent trades, one count query for whitelists, and one new SQL function `get_platform_stats` for the counters. `page.tsx` becomes a short composition.

**Tech Stack:** Next.js 15 App Router (client page), React 18, TypeScript, Tailwind (project tokens), @tanstack/react-query, Supabase (PostgREST), lucide-react icons, Postgres SQL function, pglite for the SQL test.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-10-14-home-page-rebuild-design.md`. One platform, no version labels on the page (no "V1"/"V2" wording in user-facing copy).
- Fee numbers mirror the contract constants exactly: `BASE_FEE_BPS = 100` (1%), `PLATFORM_SHARE_BPS = 50` (0.5%), `MAX_CREATOR_TAX_BPS = 300` (3%). Creation fee `0.0005 ETH`. Snipe tax `99%` at launch, `0` after `3` seconds. Whitelist max `10` wallets. Stealth max `60` minutes. Graduation at `4.2 ETH` of value.
- Pairs named in copy: ETH, USDG, cbBTC, SPY, NVDA, COIN, TSLA, AAPL.
- Styling: reuse existing Tailwind tokens and components (`bg-grad-panel`, `border-line`, `rounded-panel`, `text-muted`, `text-chrome`, `text-silver`, `text-cream`, `text-ignite`, `text-gold`, `text-green`, `text-down`, `font-display`, `shadow-goldGlow`, `Reveal`, `Button`). Mobile: 16 px side gutters (`px-4`), no horizontal page scroll.
- Never guess token decimals; all amounts here are 18-decimal tokens or ETH values already computed by the indexer.
- Motion: anything animated respects `prefers-reduced-motion`.
- Frontend tests are standalone scripts: `cd frontend && npx tsx lib/home/<name>.test.mts` (they print `ok`/`FAIL` lines and exit non-zero on failure; import siblings with a `.js` suffix). Typecheck: `cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?`.
- Migrations are run by the operator, never from this machine. Indexer SQL tests: `cd indexer && npx tsx <file>`.
- Commits: path-limited on branch `ignitionx`; never `git add -A`; never stage `types/ethers-contracts/**`, `frontend/tsconfig.tsbuildinfo`, `.superpowers/**`, `frontend/.env.local`; do not push.
- Deviations from the spec agreed during planning (the spec is updated to match): the fourth counter is **Graduated** (coins that reached 4.2 ETH of value), not "Paid to holders" (rewards in USDG/cbBTC/stocks have no ETH value in the database); live trades show the coin's **current** market cap ("cap"), not the cap at the trade; the board's pair filter lists the pairs that coins on the board actually use (ETH plus each `pair_symbol` seen), not a contract read.

---

## File Structure

| File | Responsibility |
|---|---|
| `frontend/lib/home/boardParams.ts` | Board state type, defaults, parse/serialize to the query string |
| `frontend/lib/home/filterLaunches.ts` | Pure filtering/sorting of launches for the board; pair list |
| `frontend/lib/home/recentTrades.ts` | Map raw swap rows (both launch kinds) to display trades; size thresholds |
| `frontend/lib/home/spotlight.ts` | Pick the spotlight coin per category; pick the trending top 10 |
| `frontend/lib/home/feeRouting.ts` | Fee split numbers for the diagram |
| `frontend/hooks/home/usePlatformStats.ts` | Calls `get_platform_stats` |
| `frontend/hooks/home/useRecentTrades.ts` | Polls recent swaps |
| `frontend/hooks/home/useWhitelistCounts.ts` | Whitelist size per launch |
| `frontend/components/home/RollingNumber.tsx` | Digit-roll display of a formatted value |
| `frontend/components/home/HomeHero.tsx` | Compact hero with four counters |
| `frontend/components/home/TrendingStrip.tsx` | Ranked top-10 chips |
| `frontend/components/home/Spotlight.tsx` | Featured coin with category tabs |
| `frontend/components/home/LiveTrades.tsx` | Live trades feed with size chips |
| `frontend/components/home/BoardFilters.tsx` | Tabs, filters, sort, search, view toggle |
| `frontend/components/home/TokenTable.tsx` | Table view of the board |
| `frontend/components/home/LaunchYourWay.tsx` | Eight launch-option cards |
| `frontend/components/home/FeeRoutingDiagram.tsx` | Where the fees go |
| `frontend/components/home/EarnSection.tsx` | Staking and locker cards |
| `frontend/components/home/ToolsGrid.tsx` | Tool tiles |
| `frontend/components/TokenCard.tsx` (modify) | `% burned` and the whitelist line |
| `frontend/app/[chain]/page.tsx` (rewrite) | Composition |
| `indexer/migrations/2026-10-14-platform-stats.sql` | `get_platform_stats` |
| `indexer/src/platformStats.sql.test.ts` | pglite test of the function |

---

### Task 1: Board state and filtering logic

**Files:**
- Create: `frontend/lib/home/boardParams.ts`
- Create: `frontend/lib/home/filterLaunches.ts`
- Test: `frontend/lib/home/boardParams.test.mts`, `frontend/lib/home/filterLaunches.test.mts`

**Interfaces:**
- Consumes: `compareChainRowsDesc` from `frontend/lib/chainOrder.ts`; `launchFeeMode`, `FeeMode` from `frontend/lib/feeModePill.ts`.
- Produces:
  - `type BoardTab = "trending" | "new" | "graduating" | "graduated" | "all"`
  - `type BoardSort = "mc" | "age" | "bonding" | "change" | "burned"`
  - `type FeeFilter = "any" | "stakers" | "creator" | "burn"`, `type TaxFilter = "any" | "none" | "taxed"`, `type McFilter = "any" | "lt10k" | "10k-100k" | "gt100k"`, `type AgeFilter = "any" | "24h" | "7d" | "30d"`, `type BoardView = "cards" | "table"`
  - `interface BoardParams { tab: BoardTab; sort: BoardSort; pair: string; fee: FeeFilter; tax: TaxFilter; mc: McFilter; age: AgeFilter; q: string; view: BoardView }`
  - `DEFAULT_BOARD_PARAMS: BoardParams`
  - `parseBoardParams(sp: URLSearchParams): BoardParams`
  - `serializeBoardParams(p: BoardParams): string` (no leading `?`; only non-default keys; empty string when all default)
  - `hasActiveFilters(p: BoardParams): boolean` (pair/fee/tax/mc/age/q differ from default)
  - `interface BoardLaunch` (the fields `filterLaunches` reads; `EnrichedLaunch` satisfies it)
  - `pairOf(l: BoardLaunch): string`
  - `boardPairs(launches: BoardLaunch[]): string[]` (ETH first, then alphabetical)
  - `filterLaunches<T extends BoardLaunch>(launches: T[], p: BoardParams, now: number): T[]`

- [ ] **Step 1: Write the failing tests**

`frontend/lib/home/boardParams.test.mts`:
```ts
// Run: npx tsx lib/home/boardParams.test.mts
import { DEFAULT_BOARD_PARAMS, parseBoardParams, serializeBoardParams, hasActiveFilters, type BoardParams } from "./boardParams.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

check("empty query is the default", JSON.stringify(parseBoardParams(new URLSearchParams(""))) === JSON.stringify(DEFAULT_BOARD_PARAMS));
check("default serializes to empty", serializeBoardParams(DEFAULT_BOARD_PARAMS) === "");

const p: BoardParams = { ...DEFAULT_BOARD_PARAMS, tab: "new", sort: "burned", pair: "USDG", fee: "burn", tax: "taxed", mc: "10k-100k", age: "7d", q: "cat", view: "table" };
const s = serializeBoardParams(p);
check("round trip", JSON.stringify(parseBoardParams(new URLSearchParams(s))) === JSON.stringify(p), s);
check("only non-defaults written", serializeBoardParams({ ...DEFAULT_BOARD_PARAMS, fee: "creator" }) === "fee=creator");

const bad = parseBoardParams(new URLSearchParams("tab=x&sort=y&fee=z&tax=q&mc=w&age=v&view=u"));
check("unknown values fall back to defaults", JSON.stringify(bad) === JSON.stringify(DEFAULT_BOARD_PARAMS), JSON.stringify(bad));
check("pair is free text but trimmed, empty means any", parseBoardParams(new URLSearchParams("pair=%20")).pair === "any");
check("search trimmed", parseBoardParams(new URLSearchParams("q=%20dog%20")).q === "dog");

check("no filters on default", !hasActiveFilters(DEFAULT_BOARD_PARAMS));
check("tab and sort are not filters", !hasActiveFilters({ ...DEFAULT_BOARD_PARAMS, tab: "new", sort: "age", view: "table" }));
check("a pair is a filter", hasActiveFilters({ ...DEFAULT_BOARD_PARAMS, pair: "ETH" }));
check("search is a filter", hasActiveFilters({ ...DEFAULT_BOARD_PARAMS, q: "x" }));

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("boardParams: all ok");
```

`frontend/lib/home/filterLaunches.test.mts`:
```ts
// Run: npx tsx lib/home/filterLaunches.test.mts
import { filterLaunches, boardPairs, pairOf, type BoardLaunch } from "./filterLaunches.js";
import { DEFAULT_BOARD_PARAMS } from "./boardParams.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const NOW = Date.parse("2026-10-14T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();
let nextId = 1;
function L(over: Partial<BoardLaunch>): BoardLaunch {
  const id = nextId++;
  return {
    id, name: `Coin ${id}`, symbol: `C${id}`, token_address: `0x${String(id).padStart(40, "0")}`, block_number: String(1000 + id),
    version: 1, pair_symbol: null, base_dest: null, fee_mode: "stakers", creator_tax_bps: null,
    marketCapUsd: 5000, timestamp: hoursAgo(48), status: null, swapCount24h: 0,
    lastActivityAt: hoursAgo(1), bondingPct: 10, change24h: 0, totalBurned: 0, ...over,
  };
}

const eth1 = L({ name: "Alpha", symbol: "ALP", marketCapUsd: 50_000, swapCount24h: 9, bondingPct: 40, change24h: 5, totalBurned: 10 });
const usdg = L({ version: 2, pair_symbol: "USDG", base_dest: 2, fee_mode: null, creator_tax_bps: 300, marketCapUsd: 200_000, swapCount24h: 3, timestamp: hoursAgo(2), status: "new", totalBurned: 900 });
const cb = L({ version: 2, pair_symbol: "cbBTC", base_dest: 1, fee_mode: null, creator_tax_bps: 0, marketCapUsd: 8_000, status: "graduating", timestamp: hoursAgo(24 * 10), change24h: -3 });
const old = L({ marketCapUsd: null, status: "graduated", timestamp: hoursAgo(24 * 40), lastActivityAt: hoursAgo(100) });
const all = [eth1, usdg, cb, old];
const ids = (xs: BoardLaunch[]) => xs.map((x) => x.id).join(",");
const P = (o: Partial<typeof DEFAULT_BOARD_PARAMS>) => ({ ...DEFAULT_BOARD_PARAMS, ...o });

check("pairOf: first-generation launch is ETH", pairOf(eth1) === "ETH");
check("pairOf: pair symbol", pairOf(usdg) === "USDG");
check("pairOf: missing pair symbol on a pair launch is ETH", pairOf(L({ version: 2, pair_symbol: null })) === "ETH");
check("boardPairs: ETH first then alphabetical", boardPairs(all).join(",") === "ETH,cbBTC,USDG", boardPairs(all).join(","));

check("trending sorts by trades 24h", ids(filterLaunches(all, P({ tab: "trending" }), NOW)) === ids([eth1, usdg, cb, old]));
check("new tab", ids(filterLaunches(all, P({ tab: "new" }), NOW)) === ids([usdg]));
check("near graduation tab", ids(filterLaunches(all, P({ tab: "graduating" }), NOW)) === ids([cb]));
check("graduated tab", ids(filterLaunches(all, P({ tab: "graduated" }), NOW)) === ids([old]));
check("all tab sorts by last activity", ids(filterLaunches(all, P({ tab: "all" }), NOW))[0] === String(eth1.id));

check("pair filter", ids(filterLaunches(all, P({ tab: "all", pair: "USDG" }), NOW)) === ids([usdg]));
check("pair filter ETH keeps first-generation coins", ids(filterLaunches(all, P({ tab: "all", pair: "ETH" }), NOW)).split(",").sort().join(",") === [eth1.id, old.id].sort().join(","));
check("fee filter burn", ids(filterLaunches(all, P({ tab: "all", fee: "burn" }), NOW)) === ids([usdg]));
check("fee filter creator", ids(filterLaunches(all, P({ tab: "all", fee: "creator" }), NOW)) === ids([cb]));
check("fee filter stakers (fee_mode)", ids(filterLaunches(all, P({ tab: "all", fee: "stakers" }), NOW)).split(",").sort().join(",") === [eth1.id, old.id].sort().join(","));
check("tax filter taxed", ids(filterLaunches(all, P({ tab: "all", tax: "taxed" }), NOW)) === ids([usdg]));
check("tax filter none", !filterLaunches(all, P({ tab: "all", tax: "none" }), NOW).includes(usdg));
check("mc under 10k excludes unknown cap", ids(filterLaunches(all, P({ tab: "all", mc: "lt10k" }), NOW)) === ids([cb]));
check("mc 10k-100k", ids(filterLaunches(all, P({ tab: "all", mc: "10k-100k" }), NOW)) === ids([eth1]));
check("mc over 100k", ids(filterLaunches(all, P({ tab: "all", mc: "gt100k" }), NOW)) === ids([usdg]));
check("launched 24h", ids(filterLaunches(all, P({ tab: "all", age: "24h" }), NOW)) === ids([usdg]));
check("launched 30d excludes the 40-day coin", !filterLaunches(all, P({ tab: "all", age: "30d" }), NOW).includes(old));
check("search by name", ids(filterLaunches(all, P({ tab: "all", q: "alp" }), NOW)) === ids([eth1]));
check("search by address", ids(filterLaunches(all, P({ tab: "all", q: usdg.token_address.slice(-6) }), NOW)) === ids([usdg]));

const sorted = (sort: typeof DEFAULT_BOARD_PARAMS.sort) => ids(filterLaunches([eth1, usdg, cb], P({ tab: "new", sort }), NOW).length ? filterLaunches([eth1, usdg, cb].map((x) => ({ ...x, status: "new" as const })), P({ tab: "new", sort }), NOW) : []);
check("sort mc", sorted("mc") === ids([usdg, eth1, cb]));
check("sort bonding", sorted("bonding").startsWith(String(eth1.id)));
check("sort change", sorted("change") === ids([eth1, usdg, cb]));
check("sort burned", sorted("burned") === ids([usdg, eth1, cb]));
check("sort age newest first (block order)", sorted("age") === ids([cb, usdg, eth1]));

check("does not mutate input", ids(all) === ids([eth1, usdg, cb, old]));

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("filterLaunches: all ok");
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd frontend && npx tsx lib/home/boardParams.test.mts ; npx tsx lib/home/filterLaunches.test.mts`
Expected: both fail with "Cannot find module './boardParams.js'" / "./filterLaunches.js".

- [ ] **Step 3: Implement `boardParams.ts`**

```ts
// The board's state (tab, sort, filters, view), kept in the page's query string so a filtered view can be shared
// and survives a reload. Only values that differ from the default are written.
export type BoardTab = "trending" | "new" | "graduating" | "graduated" | "all";
export type BoardSort = "mc" | "age" | "bonding" | "change" | "burned";
export type FeeFilter = "any" | "stakers" | "creator" | "burn";
export type TaxFilter = "any" | "none" | "taxed";
export type McFilter = "any" | "lt10k" | "10k-100k" | "gt100k";
export type AgeFilter = "any" | "24h" | "7d" | "30d";
export type BoardView = "cards" | "table";

export interface BoardParams {
  tab: BoardTab;
  sort: BoardSort;
  /** "any", or a pair symbol as shown on the board (ETH, USDG, cbBTC, SPY, …). */
  pair: string;
  fee: FeeFilter;
  tax: TaxFilter;
  mc: McFilter;
  age: AgeFilter;
  q: string;
  view: BoardView;
}

export const DEFAULT_BOARD_PARAMS: BoardParams = {
  tab: "trending", sort: "mc", pair: "any", fee: "any", tax: "any", mc: "any", age: "any", q: "", view: "cards",
};

const TABS: readonly BoardTab[] = ["trending", "new", "graduating", "graduated", "all"];
const SORTS: readonly BoardSort[] = ["mc", "age", "bonding", "change", "burned"];
const FEES: readonly FeeFilter[] = ["any", "stakers", "creator", "burn"];
const TAXES: readonly TaxFilter[] = ["any", "none", "taxed"];
const MCS: readonly McFilter[] = ["any", "lt10k", "10k-100k", "gt100k"];
const AGES: readonly AgeFilter[] = ["any", "24h", "7d", "30d"];
const VIEWS: readonly BoardView[] = ["cards", "table"];

function pick<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function parseBoardParams(sp: URLSearchParams): BoardParams {
  const d = DEFAULT_BOARD_PARAMS;
  const pair = (sp.get("pair") ?? "").trim();
  return {
    tab: pick(sp.get("tab"), TABS, d.tab),
    sort: pick(sp.get("sort"), SORTS, d.sort),
    pair: pair === "" ? "any" : pair,
    fee: pick(sp.get("fee"), FEES, d.fee),
    tax: pick(sp.get("tax"), TAXES, d.tax),
    mc: pick(sp.get("mc"), MCS, d.mc),
    age: pick(sp.get("age"), AGES, d.age),
    q: (sp.get("q") ?? "").trim(),
    view: pick(sp.get("view"), VIEWS, d.view),
  };
}

export function serializeBoardParams(p: BoardParams): string {
  const out = new URLSearchParams();
  (Object.keys(DEFAULT_BOARD_PARAMS) as (keyof BoardParams)[]).forEach((k) => {
    if (p[k] !== DEFAULT_BOARD_PARAMS[k]) out.set(k, String(p[k]));
  });
  return out.toString();
}

export function hasActiveFilters(p: BoardParams): boolean {
  const d = DEFAULT_BOARD_PARAMS;
  return p.pair !== d.pair || p.fee !== d.fee || p.tax !== d.tax || p.mc !== d.mc || p.age !== d.age || p.q !== d.q;
}
```

- [ ] **Step 4: Implement `filterLaunches.ts`**

```ts
// The board's filtering and sorting, kept pure so it can be tested without a browser. Tab semantics are the ones
// the page has always had: Trending ranks by trades in the last 24 h and All by last activity (both ignore the
// sort), the other tabs filter by status and then sort.
import { compareChainRowsDesc } from "../chainOrder.js";
import { launchFeeMode, type FeeMode } from "../feeModePill.js";
import type { BoardParams } from "./boardParams.js";

export interface BoardLaunch {
  id: number;
  name: string;
  symbol: string;
  token_address: string;
  block_number: string;
  version?: 1 | 2;
  pair_symbol?: string | null;
  base_dest?: number | null;
  fee_mode: FeeMode | "stakers" | "creator" | null;
  creator_tax_bps?: number | null;
  marketCapUsd: number | null;
  timestamp: string;
  status: "new" | "graduating" | "graduated" | null;
  swapCount24h: number;
  lastActivityAt: string;
  bondingPct: number;
  change24h: number | null;
  totalBurned: number;
}

/** A launch's pair as the board names it: launches without a pair currency trade against ETH. */
export function pairOf(l: BoardLaunch): string {
  return l.version === 2 && l.pair_symbol ? l.pair_symbol : "ETH";
}

/** The pairs used by the given launches, ETH first, then alphabetical (case-insensitive). */
export function boardPairs(launches: BoardLaunch[]): string[] {
  const set = new Set(launches.map(pairOf));
  set.delete("ETH");
  return ["ETH", ...[...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))];
}

const HOUR = 3600_000;
const AGE_MS = { "24h": 24 * HOUR, "7d": 7 * 24 * HOUR, "30d": 30 * 24 * HOUR } as const;

function matches(l: BoardLaunch, p: BoardParams, now: number): boolean {
  if (p.pair !== "any" && pairOf(l) !== p.pair) return false;
  if (p.fee !== "any" && launchFeeMode(l as Parameters<typeof launchFeeMode>[0]) !== p.fee) return false;
  const tax = l.creator_tax_bps ?? 0;
  if (p.tax === "taxed" && !(tax > 0)) return false;
  if (p.tax === "none" && tax > 0) return false;
  if (p.mc !== "any") {
    const mc = l.marketCapUsd;
    if (mc == null) return false;
    if (p.mc === "lt10k" && !(mc < 10_000)) return false;
    if (p.mc === "10k-100k" && !(mc >= 10_000 && mc <= 100_000)) return false;
    if (p.mc === "gt100k" && !(mc > 100_000)) return false;
  }
  if (p.age !== "any" && !(now - Date.parse(l.timestamp) <= AGE_MS[p.age])) return false;
  if (p.q) {
    const q = p.q.toLowerCase();
    if (!(l.name.toLowerCase().includes(q) || l.symbol.toLowerCase().includes(q) || l.token_address.toLowerCase().includes(q))) return false;
  }
  return true;
}

export function filterLaunches<T extends BoardLaunch>(launches: T[], p: BoardParams, now: number): T[] {
  let list = launches.filter((l) => matches(l, p, now));
  if (p.tab === "new") list = list.filter((l) => l.status === "new");
  else if (p.tab === "graduating") list = list.filter((l) => l.status === "graduating");
  else if (p.tab === "graduated") list = list.filter((l) => l.status === "graduated");

  if (p.tab === "trending") return [...list].sort((a, b) => b.swapCount24h - a.swapCount24h);
  if (p.tab === "all") return [...list].sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
  return [...list].sort((a, b) => {
    if (p.sort === "mc") return (b.marketCapUsd ?? 0) - (a.marketCapUsd ?? 0);
    if (p.sort === "age") return compareChainRowsDesc(a, b);
    if (p.sort === "bonding") return b.bondingPct - a.bondingPct;
    if (p.sort === "change") return (b.change24h ?? -Infinity) - (a.change24h ?? -Infinity);
    return b.totalBurned - a.totalBurned;
  });
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd frontend && npx tsx lib/home/boardParams.test.mts && npx tsx lib/home/filterLaunches.test.mts`
Expected: `boardParams: all ok` and `filterLaunches: all ok`. If `compareChainRowsDesc`'s `ChainRow` type does not accept `BoardLaunch` (it needs `block_number`, optional `log_index`, `id`), adjust only the `BoardLaunch` field types, not `chainOrder.ts`.

- [ ] **Step 6: Typecheck**

Run: `cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?`
Expected: `EXIT=0`. `EnrichedLaunch` must be assignable to `BoardLaunch` (check with a throwaway `const _x: BoardLaunch = {} as EnrichedLaunch;` locally, then delete it).

- [ ] **Step 7: Commit**

```bash
git add frontend/lib/home/boardParams.ts frontend/lib/home/boardParams.test.mts frontend/lib/home/filterLaunches.ts frontend/lib/home/filterLaunches.test.mts
git commit -m "Home: board state in the query string and pure board filtering (pair, fees go to, tax, market cap, launch date, search, sorts incl. most burned)"
```

---

### Task 2: Platform counters (SQL function + hook)

**Files:**
- Create: `indexer/migrations/2026-10-14-platform-stats.sql`
- Create: `indexer/src/platformStats.sql.test.ts`
- Modify: `indexer/package.json` (append the test to `test:launch`)
- Create: `frontend/hooks/home/usePlatformStats.ts`

**Interfaces:**
- Produces: SQL `public.get_platform_stats(p_chain_id bigint, p_weth text) returns table(coins_launched bigint, coins_graduated bigint, volume_eth numeric, traders bigint)`; hook `usePlatformStats(chain: ChainUiConfig): { data: PlatformStats | null; isLoading: boolean }` with `interface PlatformStats { coinsLaunched: number; coinsGraduated: number; volumeEth: number; traders: number }`.

Facts the SQL relies on (verified in the repo):
- `launches(id, chain_id, token_address, version, graduated, stealth_until timestamptz)`; `hidden_launches(launch_id)`.
- `swaps(chain_id, launch_id, wallet, is_fee_liquidation, amount0, amount1, volume_eth)`. First-generation (version 1) rows hold the pool's deltas: the WETH side is `amount1` when the token sorts before WETH, else `amount0` (see `frontend/hooks/useTradesHistory.ts` `mapSwapRow`). Version 2 rows carry `volume_eth` (null when the indexer had no ETH price for the pair).
- `wallet` is null on fee-liquidation and buy-back rows.

- [ ] **Step 1: Write the failing test** (`indexer/src/platformStats.sql.test.ts`)

```ts
// Run: npx tsx src/platformStats.sql.test.ts
// Executes the migration against an in-memory Postgres (pglite) seeded with the few columns the function reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const sql = readFileSync(new URL("../migrations/2026-10-14-platform-stats.sql", import.meta.url), "utf8");
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create table launches (id bigint primary key, chain_id bigint, token_address text, version smallint, graduated boolean default false, stealth_until timestamptz);
  create table hidden_launches (launch_id bigint primary key);
  create table swaps (chain_id bigint, launch_id bigint, wallet text, is_fee_liquidation boolean default false, amount0 numeric, amount1 numeric, volume_eth numeric);
`);
await db.exec(sql);

const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
await db.exec(`
  -- 1: token sorts before WETH -> WETH is amount1
  insert into launches values (1, 2, '0x0000000000000000000000000000000000000001', 1, true, null);
  -- 2: token sorts after WETH -> WETH is amount0
  insert into launches values (2, 2, '0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF', 1, false, null);
  -- 3: pair launch, volume_eth
  insert into launches values (3, 2, '0x00000000000000000000000000000000000000A3', 2, false, null);
  -- 4: hidden; 5: still in stealth; 6: other chain
  insert into launches values (4, 2, '0x00000000000000000000000000000000000000A4', 1, true, null);
  insert into hidden_launches values (4);
  insert into launches values (5, 2, '0x00000000000000000000000000000000000000A5', 2, false, now() + interval '1 hour');
  insert into launches values (6, 1, '0x00000000000000000000000000000000000000A6', 1, false, null);

  insert into swaps values (2, 1, '0xA', false, -1000, 2000000000000000000, null);   -- 2 ETH
  insert into swaps values (2, 1, '0xB', false, 500, -500000000000000000, null);     -- 0.5 ETH
  insert into swaps values (2, 1, null, true, 1, -9000000000000000000, null);         -- fee liquidation: ignored
  insert into swaps values (2, 2, '0xA', false, 3000000000000000000, -7, null);       -- 3 ETH (amount0)
  insert into swaps values (2, 3, '0xC', false, 7, -7, 1.25);                          -- 1.25 ETH
  insert into swaps values (2, 3, '0xD', false, 7, -7, null);                          -- no price: counts as a trader, 0 volume
  insert into swaps values (2, 4, '0xE', false, -1, 9000000000000000000, null);       -- hidden launch: ignored
  insert into swaps values (2, 5, '0xF', false, 1, -1, 4);                             -- stealth launch: ignored
  insert into swaps values (1, 6, '0xG', false, -1, 9000000000000000000, null);       -- other chain: ignored
`);

const r = await db.query<{ coins_launched: number; coins_graduated: number; volume_eth: string; traders: number }>(
  `select * from public.get_platform_stats(2, $1)`, [WETH]);
const row = r.rows[0];
assert.equal(Number(row.coins_launched), 3, "launches 1,2,3 (hidden and stealth excluded)");
assert.equal(Number(row.coins_graduated), 1, "launch 1 (launch 4 is hidden)");
assert.equal(Number(row.volume_eth), 6.75, `2 + 0.5 + 3 + 1.25 = 6.75, got ${row.volume_eth}`);
assert.equal(Number(row.traders), 4, "0xA, 0xB, 0xC, 0xD");

const body = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
assert.match(body, /grant execute on function public\.get_platform_stats\(bigint, text\) to anon, authenticated/);
assert.match(body, /security definer/);
assert.doesNotMatch(body, /drop table|truncate|delete from|alter table/i, "read-only function only");
console.log("platformStats.sql: ok");
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd indexer && npx tsx src/platformStats.sql.test.ts`
Expected: FAIL, ENOENT on `2026-10-14-platform-stats.sql`.

- [ ] **Step 3: Write the migration** (`indexer/migrations/2026-10-14-platform-stats.sql`)

```sql
-- Home page counters: coins launched, coins graduated, all-time volume (ETH value) and unique traders on one chain.
-- Read-only; run by the operator. Same visibility rules as the public lists: admin-hidden launches and launches
-- still inside their stealth window are left out.
--   volume: a first-generation swap's WETH leg (amount1 when the token sorts before WETH, else amount0, the pool's
--           own deltas, as frontend/hooks/useTradesHistory.ts reads them), a pair launch's indexer-computed
--           volume_eth (null, i.e. 0 here, when the pair had no ETH price at that block);
--   traders: distinct non-null wallets; fee-liquidation and buy-back rows have none and are excluded anyway.
create or replace function public.get_platform_stats(p_chain_id bigint, p_weth text)
returns table(coins_launched bigint, coins_graduated bigint, volume_eth numeric, traders bigint)
language sql stable security definer
set search_path to 'public'
as $$
  with visible as (
    select l.id, l.token_address, l.version, l.graduated
    from public.launches l
    where l.chain_id = p_chain_id
      and not exists (select 1 from public.hidden_launches h where h.launch_id = l.id)
      and (l.stealth_until is null or l.stealth_until <= now())
  ),
  trades as (
    select s.wallet,
           case
             when v.version = 2 then coalesce(s.volume_eth, 0)
             when lower(v.token_address) < lower(p_weth) then abs(s.amount1::numeric) / 1e18
             else abs(s.amount0::numeric) / 1e18
           end as eth
    from public.swaps s
    join visible v on v.id = s.launch_id
    where s.chain_id = p_chain_id
      and not coalesce(s.is_fee_liquidation, false)
  )
  select (select count(*) from visible)::bigint,
         (select count(*) from visible where graduated)::bigint,
         (select coalesce(sum(eth), 0) from trades)::numeric,
         (select count(distinct wallet) from trades where wallet is not null)::bigint;
$$;

grant execute on function public.get_platform_stats(bigint, text) to anon, authenticated;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd indexer && npx tsx src/platformStats.sql.test.ts`
Expected: `platformStats.sql: ok`. If pglite rejects `create role` because the role exists, drop that line; if it rejects `security definer` without a function owner, keep the function and the assertion (pglite runs as superuser).

- [ ] **Step 5: Add the test to the indexer suite**

In `indexer/package.json`, append ` && tsx src/platformStats.sql.test.ts` to the end of the `test:launch` script. Run: `cd indexer && npm run -s test:launch` — Expected: all lines ok, exit 0.

- [ ] **Step 6: Write the hook** (`frontend/hooks/home/usePlatformStats.ts`)

```ts
// The home page's four counters, from get_platform_stats (indexer/migrations/2026-10-14-platform-stats.sql).
// Until the operator has run that migration the call fails; the hook then returns null and the hero shows dashes.
import { useQuery } from "@tanstack/react-query";
import type { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export interface PlatformStats {
  coinsLaunched: number;
  coinsGraduated: number;
  volumeEth: number;
  traders: number;
}

export function usePlatformStats(chain: ChainUiConfig) {
  const q = useQuery({
    queryKey: ["platformStats", chain.slug],
    queryFn: async (): Promise<PlatformStats | null> => {
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
      if (!chainRow) return null;
      const { data, error } = await supabase.rpc("get_platform_stats", { p_chain_id: chainRow.id, p_weth: chain.wethAddress });
      if (error || !data || !data[0]) return null;
      const r = data[0] as { coins_launched: number | string; coins_graduated: number | string; volume_eth: number | string; traders: number | string };
      return {
        coinsLaunched: Number(r.coins_launched),
        coinsGraduated: Number(r.coins_graduated),
        volumeEth: Number(r.volume_eth),
        traders: Number(r.traders),
      };
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  return { data: q.data ?? null, isLoading: q.isLoading };
}
```

- [ ] **Step 7: Typecheck and commit**

Run: `cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?` — Expected `EXIT=0`.
```bash
git add indexer/migrations/2026-10-14-platform-stats.sql indexer/src/platformStats.sql.test.ts indexer/package.json frontend/hooks/home/usePlatformStats.ts
git commit -m "Home counters: get_platform_stats (coins launched, graduated, all-time ETH volume, traders; hidden and stealth excluded) with a pglite test, and usePlatformStats"
```

---

### Task 3: Recent trades (mapping + polling hook)

**Files:**
- Create: `frontend/lib/home/recentTrades.ts`
- Test: `frontend/lib/home/recentTrades.test.mts`
- Create: `frontend/hooks/home/useRecentTrades.ts`

**Interfaces:**
- Consumes: `mapV2Swap`, `V2SwapDbRow` from `frontend/lib/v2/tokenPage.ts`.
- Produces:
  - `interface RecentSwapRow extends V2SwapDbRow { launch_id: number; launches: { token_address: string; symbol: string; version: number | null; token_is_currency0: boolean | null; pair_decimals: number | null } | null }`
  - `interface HomeTrade { key: string; tokenAddress: string; symbol: string; side: "buy" | "sell"; valueEth: number | null; timestamp: string; txHash: string }`
  - `mapRecentTrade(row: RecentSwapRow, weth: string): HomeTrade | null`
  - `type TradeSize = "any" | "100" | "1000"`
  - `meetsSize(t: HomeTrade, size: TradeSize, ethUsd: number | undefined): boolean`
  - hook `useRecentTrades(chain: ChainUiConfig): { trades: HomeTrade[]; isLoading: boolean }`

- [ ] **Step 1: Write the failing test** (`frontend/lib/home/recentTrades.test.mts`)

```ts
// Run: npx tsx lib/home/recentTrades.test.mts
import { mapRecentTrade, meetsSize, type RecentSwapRow } from "./recentTrades.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const base = { tx_hash: "0xt", timestamp: "2026-10-14T00:00:00Z", block_number: "10", log_index: 3, launch_id: 1 };

// First generation, token sorts before WETH: amount0 = token, amount1 = WETH (pool deltas). Pool sent tokens out -> buy.
const v1Buy: RecentSwapRow = { ...base, wallet: "0xA", amount0: "-1000000000000000000", amount1: "2000000000000000000",
  launches: { token_address: "0x0000000000000000000000000000000000000001", symbol: "ONE", version: 1, token_is_currency0: null, pair_decimals: null } };
const t1 = mapRecentTrade(v1Buy, WETH);
check("v1 buy side", t1?.side === "buy");
check("v1 value is the WETH leg", t1?.valueEth === 2, String(t1?.valueEth));
check("key is tx:log", t1?.key === "0xt:3");

// Token sorts after WETH: amount0 = WETH, amount1 = token. Pool received tokens -> sell.
const v1Sell: RecentSwapRow = { ...base, wallet: "0xB", amount0: "-500000000000000000", amount1: "7",
  launches: { token_address: "0xFFfFfFffFFfffFFfFfFFFFFffFFFffffFfFFFfF", symbol: "FF", version: 1, token_is_currency0: null, pair_decimals: null } };
const t2 = mapRecentTrade(v1Sell, WETH);
check("v1 sell side (token after WETH)", t2?.side === "sell");
check("v1 sell value", t2?.valueEth === 0.5, String(t2?.valueEth));

// Pair launch (V4 swapper deltas): token positive = buy. Value from volume_eth.
const v2Buy: RecentSwapRow = { ...base, wallet: "0xC", amount0: "1000", amount1: "-1000000", volume_eth: "0.25",
  launches: { token_address: "0x00000000000000000000000000000000000000A3", symbol: "PAIR", version: 2, token_is_currency0: true, pair_decimals: 6 } };
const t3 = mapRecentTrade(v2Buy, WETH);
check("v2 buy side", t3?.side === "buy");
check("v2 value present", t3 !== null && t3.valueEth !== null && t3.valueEth > 0, String(t3?.valueEth));

check("no wallet (buy-back) is not a trade", mapRecentTrade({ ...v1Buy, wallet: null }, WETH) === null);
check("fee liquidation is not a trade", mapRecentTrade({ ...v1Buy, is_fee_liquidation: true }, WETH) === null);
check("missing launch is not a trade", mapRecentTrade({ ...v1Buy, launches: null }, WETH) === null);

check("any size always", meetsSize({ ...t1!, valueEth: null }, "any", undefined));
check("$100 with price", meetsSize({ ...t1!, valueEth: 0.05 }, "100", 2500)); // $125
check("under $100", !meetsSize({ ...t1!, valueEth: 0.03 }, "100", 2500)); // $75
check("$1k", meetsSize({ ...t1!, valueEth: 0.5 }, "1000", 2500)); // $1,250
check("unknown value hidden by a size filter", !meetsSize({ ...t1!, valueEth: null }, "100", 2500));
check("no ETH price hides sized trades", !meetsSize({ ...t1!, valueEth: 10 }, "100", undefined));

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("recentTrades: all ok");
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend && npx tsx lib/home/recentTrades.test.mts` — Expected: module not found.

- [ ] **Step 3: Implement `recentTrades.ts`**

```ts
// Recent trades across all coins for the home page feed. A first-generation swap row holds the pool's deltas
// (negative token amount = the pool paid tokens out = a buy; the WETH leg is the value), the same reading as
// hooks/useTradesHistory.ts. A pair launch's row holds the swapper's deltas and is read by mapV2Swap.
import { formatEther } from "viem";
import { mapV2Swap, type V2SwapDbRow } from "../v2/tokenPage.js";

export interface RecentSwapRow extends V2SwapDbRow {
  launch_id: number;
  launches: {
    token_address: string;
    symbol: string;
    version: number | null;
    token_is_currency0: boolean | null;
    pair_decimals: number | null;
  } | null;
}

export interface HomeTrade {
  key: string;
  tokenAddress: string;
  symbol: string;
  side: "buy" | "sell";
  /** ETH value of the trade, or null when the indexer had no ETH price for the pair. */
  valueEth: number | null;
  timestamp: string;
  txHash: string;
}

export function mapRecentTrade(row: RecentSwapRow, weth: string): HomeTrade | null {
  const l = row.launches;
  if (!l || !row.wallet || row.is_fee_liquidation) return null;
  const key = `${row.tx_hash}:${row.log_index ?? 0}`;
  if (l.version === 2) {
    const t = mapV2Swap(row, Boolean(l.token_is_currency0), l.pair_decimals ?? 18);
    if (!t) return null;
    return { key, tokenAddress: l.token_address, symbol: l.symbol, side: t.type, valueEth: t.ethAmount, timestamp: row.timestamp, txHash: row.tx_hash };
  }
  const tokenIsToken0 = l.token_address.toLowerCase() < weth.toLowerCase();
  const tokenRaw = BigInt(tokenIsToken0 ? row.amount0 : row.amount1);
  const wethRaw = BigInt(tokenIsToken0 ? row.amount1 : row.amount0);
  return {
    key,
    tokenAddress: l.token_address,
    symbol: l.symbol,
    side: tokenRaw < 0n ? "buy" : "sell",
    valueEth: Number(formatEther(wethRaw < 0n ? -wethRaw : wethRaw)),
    timestamp: row.timestamp,
    txHash: row.tx_hash,
  };
}

export type TradeSize = "any" | "100" | "1000";

export function meetsSize(t: HomeTrade, size: TradeSize, ethUsd: number | undefined): boolean {
  if (size === "any") return true;
  if (t.valueEth == null || !ethUsd) return false;
  return t.valueEth * ethUsd >= Number(size);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd frontend && npx tsx lib/home/recentTrades.test.mts` — Expected `recentTrades: all ok`. If `lib/v2/tokenPage.ts` imports a path alias (`@/...`) that tsx cannot resolve in a standalone script, check how `lib/ownTrades.test.mts` imports it and follow that pattern (it already tests code that uses `mapV2Swap`).

- [ ] **Step 5: Write the hook** (`frontend/hooks/home/useRecentTrades.ts`)

```ts
// Polls the latest swaps across all coins on the chain. Rows of hidden or still-stealthy launches are filtered out
// by the page (it keeps only trades whose token is on the board).
import { useQuery } from "@tanstack/react-query";
import type { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { mapRecentTrade, type HomeTrade, type RecentSwapRow } from "@/lib/home/recentTrades";

const LIMIT = 60;

export function useRecentTrades(chain: ChainUiConfig) {
  const q = useQuery({
    queryKey: ["homeRecentTrades", chain.slug],
    queryFn: async (): Promise<HomeTrade[]> => {
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
      if (!chainRow) return [];
      const { data, error } = await supabase
        .from("swaps")
        .select(
          "launch_id, wallet, amount0, amount1, tx_hash, timestamp, block_number, log_index, is_fee_liquidation, fee_platform, fee_base, fee_tax, snipe_tax_tokens, volume_eth, launches ( token_address, symbol, version, token_is_currency0, pair_decimals )",
        )
        .eq("chain_id", chainRow.id)
        .eq("is_fee_liquidation", false)
        .order("block_number", { ascending: false })
        .order("log_index", { ascending: false })
        .limit(LIMIT);
      if (error) throw error;
      return ((data ?? []) as unknown as RecentSwapRow[])
        .map((r) => mapRecentTrade(r, chain.wethAddress))
        .filter((t): t is HomeTrade => t !== null);
    },
    staleTime: 10_000,
    refetchInterval: 15_000,
  });
  return { trades: q.data ?? [], isLoading: q.isLoading, isError: q.isError };
}
```

- [ ] **Step 6: Typecheck and commit**

Run: `cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?` — Expected `EXIT=0`.
```bash
git add frontend/lib/home/recentTrades.ts frontend/lib/home/recentTrades.test.mts frontend/hooks/home/useRecentTrades.ts
git commit -m "Home: recent trades across all coins (both launch kinds mapped to side and ETH value, size chips) polled every 15 s"
```

---

### Task 4: Spotlight picks, trending top 10, whitelist counts

**Files:**
- Create: `frontend/lib/home/spotlight.ts`
- Test: `frontend/lib/home/spotlight.test.mts`
- Create: `frontend/hooks/home/useWhitelistCounts.ts`

**Interfaces:**
- Consumes: `BoardLaunch` from Task 1.
- Produces:
  - `type SpotlightKind = "hot" | "largest" | "newest" | "graduation"`
  - `interface SpotlightLaunch extends BoardLaunch { trendingScore: number }`
  - `pickSpotlight<T extends SpotlightLaunch>(launches: T[], kind: SpotlightKind): T | null`
  - `topTrending<T extends SpotlightLaunch>(launches: T[], n?: number): T[]` (default 10)
  - hook `useWhitelistCounts(chain: ChainUiConfig, launchIds: number[]): Map<number, number>`

- [ ] **Step 1: Write the failing test** (`frontend/lib/home/spotlight.test.mts`)

```ts
// Run: npx tsx lib/home/spotlight.test.mts
import { pickSpotlight, topTrending, type SpotlightLaunch } from "./spotlight.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
let id = 1;
function S(o: Partial<SpotlightLaunch>): SpotlightLaunch {
  const n = id++;
  return { id: n, name: `C${n}`, symbol: `C${n}`, token_address: `0x${n}`, block_number: String(100 + n), version: 1, pair_symbol: null,
    base_dest: null, fee_mode: "stakers", creator_tax_bps: null, marketCapUsd: 1000, timestamp: "2026-10-01T00:00:00Z", status: null,
    swapCount24h: 0, lastActivityAt: "2026-10-01T00:00:00Z", bondingPct: 0, change24h: 0, totalBurned: 0, trendingScore: 0, ...o };
}
const a = S({ swapCount24h: 50, marketCapUsd: 9000, bondingPct: 30, trendingScore: 0.2 });
const b = S({ swapCount24h: 5, marketCapUsd: 90000, bondingPct: 95, trendingScore: 0.9, status: "graduated" });
const c = S({ swapCount24h: 9, marketCapUsd: 4000, bondingPct: 70, trendingScore: 0.5 });
const all = [a, b, c];

check("hot = most trades 24h", pickSpotlight(all, "hot")?.id === a.id);
check("largest = market cap", pickSpotlight(all, "largest")?.id === b.id);
check("newest = latest block", pickSpotlight(all, "newest")?.id === c.id);
check("graduation = highest bonding not yet graduated", pickSpotlight(all, "graduation")?.id === c.id);
check("empty list", pickSpotlight([], "hot") === null);
check("hot with no trades falls back to null", pickSpotlight([S({ swapCount24h: 0 })], "hot") === null);
check("top trending by score", topTrending(all).map((x) => x.id).join(",") === [b.id, c.id, a.id].join(","));
check("top trending caps n", topTrending(all, 2).length === 2);
check("top trending skips zero score", topTrending([S({ trendingScore: 0 })]).length === 0);

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("spotlight: all ok");
```

- [ ] **Step 2: Run it to verify it fails** — `cd frontend && npx tsx lib/home/spotlight.test.mts` → module not found.

- [ ] **Step 3: Implement `spotlight.ts`**

```ts
// Which coin the spotlight shows for each tab, and the trending top 10. Pure, from the board's launch list.
import { compareChainRowsDesc } from "../chainOrder.js";
import type { BoardLaunch } from "./filterLaunches.js";

export type SpotlightKind = "hot" | "largest" | "newest" | "graduation";

export interface SpotlightLaunch extends BoardLaunch {
  trendingScore: number;
}

function maxBy<T>(xs: T[], key: (x: T) => number): T | null {
  let best: T | null = null;
  let bestKey = -Infinity;
  for (const x of xs) {
    const k = key(x);
    if (k > bestKey) { best = x; bestKey = k; }
  }
  return best;
}

export function pickSpotlight<T extends SpotlightLaunch>(launches: T[], kind: SpotlightKind): T | null {
  if (launches.length === 0) return null;
  if (kind === "hot") {
    const hot = maxBy(launches, (l) => l.swapCount24h);
    return hot && hot.swapCount24h > 0 ? hot : null;
  }
  if (kind === "largest") return maxBy(launches.filter((l) => l.marketCapUsd != null), (l) => l.marketCapUsd ?? 0);
  if (kind === "newest") return [...launches].sort(compareChainRowsDesc)[0] ?? null;
  return maxBy(launches.filter((l) => l.status !== "graduated"), (l) => l.bondingPct);
}

export function topTrending<T extends SpotlightLaunch>(launches: T[], n = 10): T[] {
  return launches.filter((l) => l.trendingScore > 0).sort((a, b) => b.trendingScore - a.trendingScore).slice(0, n);
}
```

- [ ] **Step 4: Run the test** — Expected `spotlight: all ok`.

- [ ] **Step 5: Write `useWhitelistCounts.ts`**

```ts
// How many wallets each launch whitelisted (public table launch_whitelist, at most ten per launch). One query for
// all the launches on the page; launches with no whitelist are absent from the map.
import { useQuery } from "@tanstack/react-query";
import type { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export function useWhitelistCounts(chain: ChainUiConfig, launchIds: number[]): Map<number, number> {
  const ids = [...launchIds].sort((a, b) => a - b);
  const q = useQuery({
    queryKey: ["whitelistCounts", chain.slug, ids.join(",")],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("launch_whitelist").select("launch_id").in("launch_id", ids);
      if (error) throw error;
      const m = new Map<number, number>();
      for (const r of (data ?? []) as { launch_id: number }[]) m.set(Number(r.launch_id), (m.get(Number(r.launch_id)) ?? 0) + 1);
      return m;
    },
    staleTime: 5 * 60_000,
  });
  return q.data ?? new Map();
}
```

- [ ] **Step 6: Typecheck and commit**

```bash
git add frontend/lib/home/spotlight.ts frontend/lib/home/spotlight.test.mts frontend/hooks/home/useWhitelistCounts.ts
git commit -m "Home: spotlight picks (hot, largest, newest, near graduation), trending top 10, whitelist counts per launch"
```

---

### Task 5: Top of the page (rolling numbers, hero, trending strip, spotlight, live trades)

**Files:**
- Create: `frontend/components/home/RollingNumber.tsx`, `HomeHero.tsx`, `TrendingStrip.tsx`, `Spotlight.tsx`, `LiveTrades.tsx`

**Interfaces:**
- Consumes: `PlatformStats` (Task 2), `HomeTrade`, `TradeSize`, `meetsSize` (Task 3), `pickSpotlight`, `topTrending`, `SpotlightKind` (Task 4), `EnrichedLaunch` (`@/hooks/useLaunchesWithStats`), `ChainUiConfig`, `featureHref`, `tokenHref` (`@/lib/routes`), `useSubdomain` (`@/lib/subdomain-context`), `formatCompactUsd`, `formatUsd` (`@/lib/format`), `launchFeeMode` + `feeModePill` (`@/lib/feeModePill`), `pairOf` (Task 1), `TimeAgo` (find its import in `components/TokenCard.tsx` and reuse it).
- Produces:
  - `RollingNumber({ value }: { value: string })`
  - `HomeHero({ chain, stats, ethUsd }: { chain: ChainUiConfig; stats: PlatformStats | null; ethUsd: number | undefined })`
  - `TrendingStrip({ chain, launches }: { chain: ChainUiConfig; launches: EnrichedLaunch[] })`
  - `Spotlight({ chain, launches, whitelistCounts, ethUsd }: { chain: ChainUiConfig; launches: EnrichedLaunch[]; whitelistCounts: Map<number, number>; ethUsd: number | undefined })`
  - `LiveTrades({ chain, trades, launchesByAddress, ethUsd }: { chain: ChainUiConfig; trades: HomeTrade[]; launchesByAddress: Map<string, EnrichedLaunch>; ethUsd: number | undefined })`

- [ ] **Step 1: `RollingNumber.tsx`**

```tsx
"use client";
// Shows a formatted value (e.g. "$12.4K") whose digits roll to their new value when it changes, as on Pons.
// Non-digit characters render as they are. Under prefers-reduced-motion the value simply swaps.
import { useEffect, useState } from "react";

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

export function RollingNumber({ value, className = "" }: { value: string; className?: string }) {
  const reduced = useReducedMotion();
  if (reduced) return <span className={className}>{value}</span>;
  return (
    <span className={`inline-flex tabular-nums ${className}`} aria-label={value}>
      {value.split("").map((ch, i) =>
        /\d/.test(ch) ? (
          <span key={i} aria-hidden className="relative inline-block h-[1em] overflow-hidden leading-none">
            <span
              className="flex flex-col transition-transform duration-500 ease-out"
              style={{ transform: `translateY(-${Number(ch) * 10}%)` }}
            >
              {"0123456789".split("").map((d) => (
                <span key={d} className="h-[1em] leading-none">{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span key={i} aria-hidden>{ch}</span>
        ),
      )}
    </span>
  );
}
```

- [ ] **Step 2: `HomeHero.tsx`**

```tsx
"use client";
// The compact hero: headline, pitch, the no-mempool badge, the two calls to action and four live counters.
import { ArrowRight, ShieldCheck, Rocket, BarChart3, Users, GraduationCap } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import type { PlatformStats } from "@/hooks/home/usePlatformStats";
import { Button } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { RollingNumber } from "./RollingNumber";

export function HomeHero({ chain, stats, ethUsd }: { chain: ChainUiConfig; stats: PlatformStats | null; ethUsd: number | undefined }) {
  const subdomain = useSubdomain();
  const volumeUsd = stats && ethUsd ? stats.volumeEth * ethUsd : null;
  const counters = [
    { icon: Rocket, label: "Coins launched", value: stats ? stats.coinsLaunched.toLocaleString("en-US") : "—" },
    { icon: BarChart3, label: "Volume", value: volumeUsd != null ? formatCompactUsd(volumeUsd) : "—" },
    { icon: Users, label: "Traders", value: stats ? stats.traders.toLocaleString("en-US") : "—" },
    { icon: GraduationCap, label: "Graduated", value: stats ? stats.coinsGraduated.toLocaleString("en-US") : "—" },
  ];
  return (
    <section className="pt-10 pb-6 md:pt-12">
      <div className="max-w-6xl mx-auto px-4 grid lg:grid-cols-[1fr_auto] gap-8 items-center">
        <Reveal mode="mount">
          <h1 className="font-display font-black uppercase text-4xl md:text-5xl leading-[0.95] mb-3">
            <span className="text-chrome">Launch. Trade.</span> <span className="text-ignite-metal">HODL.</span>
          </h1>
          <p className="text-cream max-w-xl mb-3">
            Fair launches on {chain.name} with liquidity locked for good, the pair of your choice, and fees that go where you decide.
          </p>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-silver/25 bg-white/[0.04] px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-silver mb-5">
            <ShieldCheck size={13} className="text-green" /> No mempool · first come, first served
          </span>
          <div className="flex gap-3 flex-wrap">
            <Button href={featureHref("create", chain.slug, subdomain)} variant="green">Launch a token <ArrowRight size={16} /></Button>
            <Button href="#how-it-works" variant="ghost">How it works</Button>
          </div>
        </Reveal>
        <Reveal mode="mount" delayMs={120} className="grid grid-cols-2 gap-3 w-full lg:w-[420px]">
          {counters.map((c) => (
            <div key={c.label} className="p-4 rounded-panel border border-line bg-grad-panel">
              <c.icon size={18} className="text-silver mb-1.5" />
              <div className="font-display font-black text-2xl text-chrome leading-none"><RollingNumber value={c.value} /></div>
              <div className="text-[11px] uppercase tracking-wide font-bold text-muted mt-1.5">{c.label}</div>
            </div>
          ))}
        </Reveal>
      </div>
    </section>
  );
}
```

- [ ] **Step 3: `TrendingStrip.tsx`**

```tsx
"use client";
// The trending top 10 as one horizontal strip of ranked chips (as on Pons). Scrolls sideways on narrow screens.
import Image from "next/image";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { topTrending } from "@/lib/home/spotlight";
import { RollingNumber } from "./RollingNumber";

export function TrendingStrip({ chain, launches }: { chain: ChainUiConfig; launches: EnrichedLaunch[] }) {
  const subdomain = useSubdomain();
  const top = topTrending(launches);
  if (top.length === 0) return null;
  return (
    <section className="max-w-6xl mx-auto px-4 pb-6">
      <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">Trending</div>
      <div className="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4 snap-x">
        {top.map((l, i) => {
          const up = l.change24h != null && l.change24h >= 0;
          const logo = l.launch_metadata?.logo_url;
          return (
            <a
              key={l.id}
              href={tokenHref(chain.slug, l.token_address, subdomain)}
              className="snap-start shrink-0 flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-full border border-line bg-grad-panel hover:border-silver transition-colors"
            >
              <span className="font-display font-black text-sm text-muted w-4 text-right">{i + 1}</span>
              <span className="w-6 h-6 rounded-full overflow-hidden bg-bg-2 grid place-items-center">
                {logo ? <Image src={logo} alt={l.symbol} width={24} height={24} className="object-cover w-full h-full" /> : <span className="text-[9px] font-black text-ignite">{l.symbol.slice(0, 2)}</span>}
              </span>
              <span className="font-bold text-sm">{l.symbol}</span>
              <span className="font-mono text-xs text-ignite"><RollingNumber value={l.marketCapUsd != null ? formatCompactUsd(l.marketCapUsd) : "—"} /></span>
              <span className={`text-[11px] font-bold ${l.change24h == null ? "text-muted" : up ? "text-green" : "text-down"}`}>
                {l.change24h == null ? "—" : `${up ? "+" : "−"}${Math.abs(l.change24h).toFixed(1)}%`}
              </span>
            </a>
          );
        })}
      </div>
    </section>
  );
}
```

- [ ] **Step 4: `Spotlight.tsx`**

```tsx
"use client";
// One featured coin with tabs Hot / Largest / Newest / Near graduation, as on letscash: its key figures, where its
// fees go, its creator tax and whether a whitelist was used.
import Image from "next/image";
import { useState } from "react";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { feeModePill, launchFeeMode } from "@/lib/feeModePill";
import { pickSpotlight, type SpotlightKind } from "@/lib/home/spotlight";
import { pairOf } from "@/lib/home/filterLaunches";
import { Button } from "@/components/ui/Button";

const TABS: { kind: SpotlightKind; label: string }[] = [
  { kind: "hot", label: "Hot" },
  { kind: "largest", label: "Largest" },
  { kind: "newest", label: "Newest" },
  { kind: "graduation", label: "Near graduation" },
];

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono font-bold text-cream">{value}</div>
      <div className="text-[10px] uppercase tracking-wide text-muted font-bold">{label}</div>
    </div>
  );
}

export function Spotlight({ chain, launches, whitelistCounts, ethUsd }: {
  chain: ChainUiConfig; launches: EnrichedLaunch[]; whitelistCounts: Map<number, number>; ethUsd: number | undefined;
}) {
  const subdomain = useSubdomain();
  const [kind, setKind] = useState<SpotlightKind>("hot");
  const l = pickSpotlight(launches, kind) ?? pickSpotlight(launches, "largest");
  const usd = (eth: number) => (ethUsd && eth > 0 ? formatCompactUsd(eth * ethUsd) : "—");
  return (
    <div className="rounded-panel border border-line bg-grad-panel p-4 flex flex-col min-h-[320px]">
      <div className="flex gap-1.5 flex-wrap mb-4">
        {TABS.map((t) => (
          <button key={t.kind} onClick={() => setKind(t.kind)}
            className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors ${kind === t.kind ? "bg-grad-chrome text-[#06110B] border-transparent" : "border-line text-muted hover:text-cream"}`}>
            {t.label}
          </button>
        ))}
      </div>
      {!l ? (
        <p className="text-muted text-sm m-auto">No coins yet.</p>
      ) : (
        <>
          <div className="flex items-center gap-3 mb-4">
            <div className="w-16 h-16 rounded-xl overflow-hidden bg-bg-2 border border-line grid place-items-center shrink-0">
              {l.launch_metadata?.logo_url
                ? <Image src={l.launch_metadata.logo_url} alt={l.symbol} width={64} height={64} className="object-cover w-full h-full" />
                : <span className="font-display font-black text-lg text-ignite">{l.symbol.slice(0, 2)}</span>}
            </div>
            <div className="min-w-0">
              <div className="font-bold text-lg truncate">{l.name} <span className="text-muted font-mono text-sm">${l.symbol}</span></div>
              <div className="text-xs text-muted">Pair {pairOf(l)}</div>
            </div>
            <div className="ml-auto text-right">
              <div className="font-mono font-black text-xl text-ignite">{l.marketCapUsd != null ? formatCompactUsd(l.marketCapUsd) : "—"}</div>
              <div className={`text-xs font-bold ${l.change24h == null ? "text-muted" : l.change24h >= 0 ? "text-green" : "text-down"}`}>
                {l.change24h == null ? "—" : `${l.change24h >= 0 ? "▲" : "▼"} ${Math.abs(l.change24h).toFixed(1)}%`}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3 mb-4">
            <Stat label="Volume 7d" value={usd(l.totalVolume7dWeth)} />
            <Stat label="Volume all time" value={usd(l.totalVolumeWeth)} />
            <Stat label="Holders" value={l.holderCount.toLocaleString("en-US")} />
          </div>
          <div className="flex gap-2 flex-wrap text-[11px] mb-4">
            {(() => { const p = feeModePill(launchFeeMode(l)); return p ? <span className="px-2 py-0.5 rounded-full border border-line text-cream" title={p.title}>Fees go to {p.label.toLowerCase()}</span> : null; })()}
            {(l.creator_tax_bps ?? 0) > 0 && <span className="px-2 py-0.5 rounded-full border border-gold/40 text-gold">Creator tax {((l.creator_tax_bps ?? 0) / 100).toFixed(1)}%</span>}
            {(whitelistCounts.get(l.id) ?? 0) > 0 && <span className="px-2 py-0.5 rounded-full border border-line text-muted">Whitelist used: {whitelistCounts.get(l.id)} wallet{whitelistCounts.get(l.id) === 1 ? "" : "s"}</span>}
          </div>
          <div className="mt-auto"><Button href={tokenHref(chain.slug, l.token_address, subdomain)} variant="green" size="sm">Trade</Button></div>
        </>
      )}
    </div>
  );
}
```

Note: the spec lists "volume 24h"; the launch list carries 7-day and all-time volume, not 24 h, so the spotlight shows **Volume 7d** and **Volume all time** (add this to the spec deviation list in Task 8).

- [ ] **Step 5: `LiveTrades.tsx`**

```tsx
"use client";
// The latest trades across all coins with size chips any / $100+ / $1k+. Only coins on the board are shown, which
// leaves out hidden launches and launches still in stealth.
import { useState } from "react";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { meetsSize, type HomeTrade, type TradeSize } from "@/lib/home/recentTrades";

const SIZES: { key: TradeSize; label: string }[] = [{ key: "any", label: "Any" }, { key: "100", label: "$100+" }, { key: "1000", label: "$1k+" }];

function ago(iso: string): string {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function LiveTrades({ chain, trades, launchesByAddress, ethUsd }: {
  chain: ChainUiConfig; trades: HomeTrade[]; launchesByAddress: Map<string, EnrichedLaunch>; ethUsd: number | undefined;
}) {
  const subdomain = useSubdomain();
  const [size, setSize] = useState<TradeSize>("any");
  const rows = trades.filter((t) => launchesByAddress.has(t.tokenAddress.toLowerCase()) && meetsSize(t, size, ethUsd)).slice(0, 25);
  return (
    <div className="rounded-panel border border-line bg-grad-panel p-4 flex flex-col min-h-[320px]">
      <div className="flex items-center justify-between mb-3">
        <div className="text-[12px] font-bold uppercase tracking-[0.2em] text-steel inline-flex items-center gap-2"><span className="pulse-dot" />Trading now</div>
        <div className="flex gap-1">
          {SIZES.map((s) => (
            <button key={s.key} onClick={() => setSize(s.key)}
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${size === s.key ? "border-silver text-cream" : "border-line text-muted hover:text-cream"}`}>{s.label}</button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted text-sm m-auto">No trades to show.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line/60 overflow-y-auto max-h-[300px]">
          {rows.map((t) => {
            const l = launchesByAddress.get(t.tokenAddress.toLowerCase());
            return (
              <li key={t.key} className="animate-[fadeIn_.3s_ease-out]">
                <a href={tokenHref(chain.slug, t.tokenAddress, subdomain)} className="grid grid-cols-[1fr_auto_auto_auto] gap-3 items-center py-1.5 text-xs hover:bg-white/[0.03]">
                  <span className="font-bold truncate">{t.symbol}</span>
                  <span className={`font-bold uppercase ${t.side === "buy" ? "text-green" : "text-down"}`}>{t.side}</span>
                  <span className="font-mono text-cream">{t.valueEth != null && ethUsd ? formatCompactUsd(t.valueEth * ethUsd) : "—"}</span>
                  <span className="text-muted w-20 text-right">{l?.marketCapUsd != null ? `${formatCompactUsd(l.marketCapUsd)} cap` : ""} · {ago(t.timestamp)}</span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
```

If Tailwind has no `fadeIn` keyframe, check `frontend/tailwind.config.*` for an existing entry animation and use it instead; otherwise drop the class (rows still update every 15 s).

- [ ] **Step 6: Typecheck** — `cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?` → `EXIT=0`. Fix any prop name that differs from the real `EnrichedLaunch` (e.g. `launch_metadata`), keeping behaviour.

- [ ] **Step 7: Commit**

```bash
git add frontend/components/home/RollingNumber.tsx frontend/components/home/HomeHero.tsx frontend/components/home/TrendingStrip.tsx frontend/components/home/Spotlight.tsx frontend/components/home/LiveTrades.tsx
git commit -m "Home: compact hero with live counters, trending top-10 strip with rolling digits, spotlight with tabs, live trades feed"
```

---

### Task 6: The board (filters, table view, card additions)

**Files:**
- Create: `frontend/components/home/BoardFilters.tsx`, `frontend/components/home/TokenTable.tsx`
- Modify: `frontend/components/TokenCard.tsx` (props and the stats area, lines 58-189)

**Interfaces:**
- Consumes: Task 1 types and helpers; `EnrichedLaunch`; `launchFeeMode`, `feeModePill`; `tokenHref`.
- Produces:
  - `BoardFilters({ params, onChange, pairs, count }: { params: BoardParams; onChange: (p: BoardParams) => void; pairs: string[]; count: number })`
  - `TokenTable({ chain, launches, ethUsd }: { chain: ChainUiConfig; launches: EnrichedLaunch[]; ethUsd: number | undefined })`
  - `TokenCard` gains optional prop `whitelistCount?: number`.

- [ ] **Step 1: `BoardFilters.tsx`**

```tsx
"use client";
// Tabs, filters, sort, search and the cards/table toggle for the board. On narrow screens the filters fold behind
// a Filters button.
import { useState } from "react";
import { Flame, Sprout, GraduationCap, Trophy, SlidersHorizontal, LayoutGrid, Rows3, type LucideIcon } from "lucide-react";
import { DEFAULT_BOARD_PARAMS, hasActiveFilters, type BoardParams, type BoardTab } from "@/lib/home/boardParams";

const TABS: { key: BoardTab; label: string; icon?: LucideIcon }[] = [
  { key: "trending", label: "Trending", icon: Flame },
  { key: "new", label: "New", icon: Sprout },
  { key: "graduating", label: "Near graduation", icon: GraduationCap },
  { key: "graduated", label: "Graduated", icon: Trophy },
  { key: "all", label: "All" },
];

const SELECT = "bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver [&>option]:bg-panel";

function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { v: T; t: string }[]; onChange: (v: T) => void }) {
  return (
    <label className="flex flex-col gap-1 text-[10px] uppercase tracking-wide font-bold text-muted">
      {label}
      <select className={SELECT} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
      </select>
    </label>
  );
}

export function BoardFilters({ params, onChange, pairs, count }: { params: BoardParams; onChange: (p: BoardParams) => void; pairs: string[]; count: number }) {
  const [open, setOpen] = useState(false);
  const set = <K extends keyof BoardParams>(k: K, v: BoardParams[K]) => onChange({ ...params, [k]: v });
  const sortable = params.tab !== "trending" && params.tab !== "all";
  return (
    <div className="mb-5 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => set("tab", t.key)}
            className={`px-3.5 py-1.5 rounded-full text-sm font-bold border transition-colors ${params.tab === t.key ? "bg-grad-chrome text-[#06110B] border-transparent shadow-goldGlow" : "border-line text-muted hover:text-cream hover:border-silver/50"}`}>
            <span className="inline-flex items-center gap-1.5">{t.icon && <t.icon size={14} strokeWidth={2.5} />}{t.label}</span>
          </button>
        ))}
        <span className="ml-auto text-xs text-muted">{count} coin{count === 1 ? "" : "s"}</span>
        <div className="flex border border-line rounded-full overflow-hidden">
          <button aria-label="Cards" onClick={() => set("view", "cards")} className={`px-2.5 py-1.5 ${params.view === "cards" ? "bg-white/10 text-cream" : "text-muted"}`}><LayoutGrid size={15} /></button>
          <button aria-label="Table" onClick={() => set("view", "table")} className={`px-2.5 py-1.5 ${params.view === "table" ? "bg-white/10 text-cream" : "text-muted"}`}><Rows3 size={15} /></button>
        </div>
        <button onClick={() => setOpen((o) => !o)} className="md:hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-line text-sm text-muted">
          <SlidersHorizontal size={14} /> Filters{hasActiveFilters(params) ? " •" : ""}
        </button>
      </div>
      <div className={`${open ? "grid" : "hidden"} md:grid grid-cols-2 md:grid-cols-[repeat(6,minmax(0,1fr))_2fr] gap-2 items-end`}>
        <Select label="Pair" value={params.pair} onChange={(v) => set("pair", v)} options={[{ v: "any", t: "Any pair" }, ...pairs.map((p) => ({ v: p, t: p }))]} />
        <Select label="Fees go to" value={params.fee} onChange={(v) => set("fee", v)} options={[{ v: "any", t: "Any" }, { v: "stakers", t: "Stakers" }, { v: "creator", t: "Creator" }, { v: "burn", t: "Burn" }]} />
        <Select label="Creator tax" value={params.tax} onChange={(v) => set("tax", v)} options={[{ v: "any", t: "Any" }, { v: "none", t: "None" }, { v: "taxed", t: "With tax" }]} />
        <Select label="Market cap" value={params.mc} onChange={(v) => set("mc", v)} options={[{ v: "any", t: "Any" }, { v: "lt10k", t: "Under $10k" }, { v: "10k-100k", t: "$10k–100k" }, { v: "gt100k", t: "Over $100k" }]} />
        <Select label="Launched" value={params.age} onChange={(v) => set("age", v)} options={[{ v: "any", t: "Any time" }, { v: "24h", t: "Last 24 h" }, { v: "7d", t: "Last 7 days" }, { v: "30d", t: "Last 30 days" }]} />
        <Select label="Sort" value={params.sort} onChange={(v) => set("sort", v)} options={[{ v: "mc", t: "Market cap" }, { v: "age", t: "Newest" }, { v: "bonding", t: "Bonding" }, { v: "change", t: "24h change" }, { v: "burned", t: "Most burned" }]} />
        <input value={params.q} onChange={(e) => set("q", e.target.value)} placeholder="Search name, ticker or address"
          className="col-span-2 md:col-span-1 bg-bg/70 border border-line rounded-lg px-3 py-1.5 text-sm text-cream outline-none focus:border-silver" />
      </div>
      {!sortable && <p className="text-[11px] text-muted -mt-1">{params.tab === "trending" ? "Trending is ranked by trades in the last 24 h." : "All is ranked by latest activity."}</p>}
      {hasActiveFilters(params) && (
        <button onClick={() => onChange({ ...DEFAULT_BOARD_PARAMS, tab: params.tab, sort: params.sort, view: params.view })} className="self-start text-xs text-gold-lite hover:text-gold">Clear filters</button>
      )}
    </div>
  );
}
```

- [ ] **Step 2: `TokenTable.tsx`**

```tsx
"use client";
// The board as a table. Columns sort client-side; the narrow layout keeps token, market cap, 24h and fees, and the
// table scrolls sideways inside its own box.
import { useState } from "react";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { feeModePill, launchFeeMode } from "@/lib/feeModePill";
import { pairOf } from "@/lib/home/filterLaunches";

type Col = "token" | "pair" | "mc" | "change" | "volume" | "holders" | "fees" | "tax" | "age" | "bonding";
const COLS: { key: Col; label: string; narrow?: boolean }[] = [
  { key: "token", label: "Token", narrow: true }, { key: "pair", label: "Pair" }, { key: "mc", label: "Market cap", narrow: true },
  { key: "change", label: "24h", narrow: true }, { key: "volume", label: "Volume 7d" }, { key: "holders", label: "Holders" },
  { key: "fees", label: "Fees go to", narrow: true }, { key: "tax", label: "Tax" }, { key: "age", label: "Age" }, { key: "bonding", label: "Bonding" },
];

function value(l: EnrichedLaunch, c: Col): number | string {
  switch (c) {
    case "token": return l.symbol.toLowerCase();
    case "pair": return pairOf(l);
    case "mc": return l.marketCapUsd ?? -1;
    case "change": return l.change24h ?? -Infinity;
    case "volume": return l.totalVolume7dWeth;
    case "holders": return l.holderCount;
    case "fees": return launchFeeMode(l) ?? "";
    case "tax": return l.creator_tax_bps ?? 0;
    case "age": return Date.parse(l.timestamp);
    case "bonding": return l.bondingPct;
  }
}

function ageText(iso: string): string {
  const h = (Date.now() - Date.parse(iso)) / 3600_000;
  return h < 24 ? `${Math.max(1, Math.floor(h))}h` : `${Math.floor(h / 24)}d`;
}

export function TokenTable({ chain, launches, ethUsd }: { chain: ChainUiConfig; launches: EnrichedLaunch[]; ethUsd: number | undefined }) {
  const subdomain = useSubdomain();
  const [sort, setSort] = useState<{ col: Col; desc: boolean } | null>(null);
  const rows = sort
    ? [...launches].sort((a, b) => {
        const va = value(a, sort.col), vb = value(b, sort.col);
        const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
        return sort.desc ? -cmp : cmp;
      })
    : launches;
  const th = (c: (typeof COLS)[number]) => (
    <th key={c.key} className={`${c.narrow ? "" : "hidden md:table-cell"} px-3 py-2 text-left font-bold uppercase tracking-wide text-[10px] text-muted cursor-pointer select-none`}
      onClick={() => setSort((s) => ({ col: c.key, desc: s?.col === c.key ? !s.desc : true }))}>
      {c.label}{sort?.col === c.key ? (sort.desc ? " ▼" : " ▲") : ""}
    </th>
  );
  return (
    <div className="overflow-x-auto rounded-panel border border-line bg-grad-panel">
      <table className="w-full text-sm">
        <thead className="border-b border-line"><tr>{COLS.map(th)}</tr></thead>
        <tbody>
          {rows.map((l) => {
            const fee = feeModePill(launchFeeMode(l));
            const up = l.change24h != null && l.change24h >= 0;
            return (
              <tr key={l.id} className="border-b border-line/60 hover:bg-white/[0.03]">
                <td className="px-3 py-2"><a href={tokenHref(chain.slug, l.token_address, subdomain)} className="font-bold hover:underline">{l.name} <span className="text-muted font-mono text-xs">${l.symbol}</span></a></td>
                <td className="hidden md:table-cell px-3 py-2">{pairOf(l)}</td>
                <td className="px-3 py-2 font-mono text-ignite">{l.marketCapUsd != null ? formatCompactUsd(l.marketCapUsd) : "—"}</td>
                <td className={`px-3 py-2 font-bold ${l.change24h == null ? "text-muted" : up ? "text-green" : "text-down"}`}>{l.change24h == null ? "—" : `${up ? "+" : "−"}${Math.abs(l.change24h).toFixed(1)}%`}</td>
                <td className="hidden md:table-cell px-3 py-2 font-mono">{ethUsd && l.totalVolume7dWeth > 0 ? formatCompactUsd(l.totalVolume7dWeth * ethUsd) : "—"}</td>
                <td className="hidden md:table-cell px-3 py-2">{l.holderCount.toLocaleString("en-US")}</td>
                <td className="px-3 py-2">{fee ? fee.label : "—"}</td>
                <td className="hidden md:table-cell px-3 py-2">{(l.creator_tax_bps ?? 0) > 0 ? `${((l.creator_tax_bps ?? 0) / 100).toFixed(1)}%` : "—"}</td>
                <td className="hidden md:table-cell px-3 py-2 text-muted">{ageText(l.timestamp)}</td>
                <td className="hidden md:table-cell px-3 py-2">{l.status === "graduated" ? "Graduated" : `${Math.round(l.bondingPct)}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
```

Note: the table shows **Volume 7d** (the launch list has no 24 h volume); add to the spec deviation list in Task 8.

- [ ] **Step 3: `TokenCard.tsx` additions**

Add `whitelistCount?: number` to the props type and destructure it. Inside the stats column, right after the description paragraph (`{description && <p …>}`), add:

```tsx
        {launchFeeMode(launch) === "burn" && launch.totalBurned > 0 && (
          <div className="text-[10.5px] text-gold mt-0.5">
            {((launch.totalBurned / PROJECT_SUPPLY) * 100).toFixed(launch.totalBurned / PROJECT_SUPPLY >= 0.1 ? 0 : 2)}% burned
          </div>
        )}
        {whitelistCount != null && whitelistCount > 0 && (
          <div className="text-[10.5px] text-muted mt-0.5 leading-tight">
            Whitelist used: the creator exempted {whitelistCount} wallet{whitelistCount === 1 ? "" : "s"} from the launch snipe tax.
          </div>
        )}
```

and add `import { PROJECT_SUPPLY } from "@/lib/launchConstants";` at the top. Keep everything else in the card unchanged (its pair, tax and fee-mode badges already exist).

- [ ] **Step 4: Typecheck and commit**

Run: `cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?` → `EXIT=0`.
```bash
git add frontend/components/home/BoardFilters.tsx frontend/components/home/TokenTable.tsx frontend/components/TokenCard.tsx
git commit -m "Board: filters (pair, fees go to, tax, market cap, launch date, sort incl. most burned), cards/table toggle, table view, % burned and plain-language whitelist line on cards"
```

---

### Task 7: Below the board (Launch your way, fee routing, earn, tools)

**Files:**
- Create: `frontend/lib/home/feeRouting.ts`, test `frontend/lib/home/feeRouting.test.mts`
- Create: `frontend/components/home/LaunchYourWay.tsx`, `FeeRoutingDiagram.tsx`, `EarnSection.tsx`, `ToolsGrid.tsx`

**Interfaces:**
- Produces:
  - `FEE = { BASE_BPS: 100, PLATFORM_BPS: 50, MAX_TAX_BPS: 300 } as const`
  - `feeSplit(taxBps: number): { totalBps: number; platformBps: number; destinationBps: number; taxBps: number }` (taxBps clamped to 0..300)
  - `bpsToPercent(bps: number): string` (e.g. 50 → "0.5%", 100 → "1%", 300 → "3%")
  - Components `LaunchYourWay({ chain })`, `FeeRoutingDiagram()`, `EarnSection({ chain })`, `ToolsGrid({ chain })`.

- [ ] **Step 1: Write the failing test** (`frontend/lib/home/feeRouting.test.mts`)

```ts
// Run: npx tsx lib/home/feeRouting.test.mts
import { FEE, feeSplit, bpsToPercent } from "./feeRouting.js";
let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
check("constants mirror the contract", FEE.BASE_BPS === 100 && FEE.PLATFORM_BPS === 50 && FEE.MAX_TAX_BPS === 300);
const s0 = feeSplit(0);
check("no tax: 1% total, 0.5 + 0.5", s0.totalBps === 100 && s0.platformBps === 50 && s0.destinationBps === 50 && s0.taxBps === 0);
const s3 = feeSplit(300);
check("3% tax on top", s3.totalBps === 400 && s3.taxBps === 300);
check("tax clamped to 3%", feeSplit(999).taxBps === 300 && feeSplit(-5).taxBps === 0);
check("percent text", bpsToPercent(50) === "0.5%" && bpsToPercent(100) === "1%" && bpsToPercent(300) === "3%" && bpsToPercent(250) === "2.5%");
if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("feeRouting: all ok");
```

- [ ] **Step 2: Run it to verify it fails** → module not found.

- [ ] **Step 3: Implement `feeRouting.ts`**

```ts
// The fee numbers the home page explains. They mirror constants that are fixed in the launch contracts
// (v2/contracts/libraries/IgnitionXFeeMath.sol: BASE_FEE_BPS, PLATFORM_SHARE_BPS, MAX_CREATOR_TAX_BPS) and can
// never change, so the page states them as constants rather than reading them.
export const FEE = { BASE_BPS: 100, PLATFORM_BPS: 50, MAX_TAX_BPS: 300 } as const;

export function feeSplit(taxBps: number) {
  const tax = Math.min(FEE.MAX_TAX_BPS, Math.max(0, Math.round(taxBps)));
  return { totalBps: FEE.BASE_BPS + tax, platformBps: FEE.PLATFORM_BPS, destinationBps: FEE.BASE_BPS - FEE.PLATFORM_BPS, taxBps: tax };
}

export function bpsToPercent(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}
```

- [ ] **Step 4: Run the test** → `feeRouting: all ok`.

- [ ] **Step 5: `LaunchYourWay.tsx`**

```tsx
"use client";
// The eight launch options, each in one sentence, with the creation fee and a call to action. Anchor target of the
// hero's "How it works" button.
import { Coins, ShieldCheck, Lock, Route, Percent, ListChecks, EyeOff, Rocket, ArrowRight, type LucideIcon } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { FEE, bpsToPercent } from "@/lib/home/feeRouting";

const OPTIONS: { icon: LucideIcon; title: string; desc: string }[] = [
  { icon: Coins, title: "Pick your pair", desc: "ETH, USDG, cbBTC or a tokenized stock: SPY, NVDA, COIN, TSLA, AAPL. Every launch starts at the same ETH value and graduates at 4.2 ETH of value." },
  { icon: ShieldCheck, title: "Fair from block one", desc: "No mempool and first-come ordering, so nobody can see a buy coming and get in front of it. A snipe tax on buys starts at 99% and falls to 0 within 3 seconds." },
  { icon: Lock, title: "Liquidity locked for good", desc: "The whole supply goes into the pool at launch and the liquidity can never be withdrawn." },
  { icon: Route, title: "Route your fees", desc: "The creator's share of every trade goes to stakers (the default), to the creator, or to buy back and burn the token." },
  { icon: Percent, title: "Optional creator tax", desc: `Up to ${bpsToPercent(FEE.MAX_TAX_BPS)} on top of the base fee, with its own destination, fixed at launch.` },
  { icon: ListChecks, title: "Public whitelist", desc: "Up to 10 wallets exempt from the snipe tax, listed on the token page with what each one bought." },
  { icon: EyeOff, title: "Stealth", desc: "Keep the coin off Ignition X's lists for up to 60 minutes. It is public on chain throughout and its page works by direct link." },
  { icon: Rocket, title: "First buy", desc: "The creator buys in the launch transaction itself, before anyone else can trade." },
];

export function LaunchYourWay({ chain }: { chain: ChainUiConfig }) {
  const subdomain = useSubdomain();
  return (
    <section id="how-it-works" className="border-t border-line py-14 md:py-16 scroll-mt-20">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal>
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">How it works</div>
          <h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-8">Launch <span className="text-chrome">your way.</span></h2>
        </Reveal>
        <Reveal delayMs={80} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {OPTIONS.map((o) => (
            <div key={o.title} className="p-4 rounded-panel border border-line bg-grad-panel transition-all duration-300 hover:-translate-y-1 hover:border-silver hover:shadow-goldGlow">
              <o.icon size={22} className="text-silver mb-2" />
              <h3 className="font-display font-bold uppercase tracking-wide text-sm mb-1">{o.title}</h3>
              <p className="text-xs text-muted leading-relaxed">{o.desc}</p>
            </div>
          ))}
        </Reveal>
        <div className="mt-6 flex items-center gap-4 flex-wrap">
          <Button href={featureHref("create", chain.slug, subdomain)} variant="green">Launch a token <ArrowRight size={16} /></Button>
          <span className="text-sm text-muted">0.0005 ETH creation fee + gas.</span>
        </div>
      </div>
    </section>
  );
}
```

- [ ] **Step 6: `FeeRoutingDiagram.tsx`**

```tsx
"use client";
// Where the fees go: 1% of every trade in the pair token, 0.5% to the platform and 0.5% to the destination the
// creator chose, plus an optional creator tax. Tabs switch the destination shown.
import { useState } from "react";
import { Reveal } from "@/components/ui/Reveal";
import { FEE, bpsToPercent, feeSplit } from "@/lib/home/feeRouting";

const DESTS = {
  stakers: { label: "Stakers", text: "paid to everyone who stakes the coin, in the pair currency" },
  creator: { label: "Creator", text: "paid to the creator's vault, claimable any time" },
  burn: { label: "Burn", text: "used to buy the coin back and burn it" },
} as const;
type Dest = keyof typeof DESTS;

export function FeeRoutingDiagram() {
  const [dest, setDest] = useState<Dest>("stakers");
  const s = feeSplit(0);
  return (
    <section className="border-t border-line py-14 md:py-16">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal>
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">Where the fees go</div>
          <h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-6">{bpsToPercent(FEE.BASE_BPS)} per trade. <span className="text-chrome">Fixed in code.</span></h2>
        </Reveal>
        <div className="flex gap-2 mb-5">
          {(Object.keys(DESTS) as Dest[]).map((d) => (
            <button key={d} onClick={() => setDest(d)} className={`px-3 py-1 rounded-full text-xs font-bold border ${dest === d ? "bg-grad-chrome text-[#06110B] border-transparent" : "border-line text-muted hover:text-cream"}`}>{DESTS[d].label}</button>
          ))}
        </div>
        <div className="grid md:grid-cols-[1fr_auto_1fr] gap-4 items-stretch">
          <div className="p-5 rounded-panel border border-line bg-grad-panel">
            <div className="font-display font-black text-4xl text-chrome">{bpsToPercent(s.totalBps)}</div>
            <p className="text-sm text-muted mt-1">of every buy and sell, taken in the pair token (ETH, USDG, …).</p>
          </div>
          <div className="hidden md:grid place-items-center text-muted text-2xl">→</div>
          <div className="grid gap-3">
            <div className="p-4 rounded-panel border border-line bg-grad-panel">
              <div className="font-display font-black text-2xl">{bpsToPercent(s.platformBps)} <span className="text-sm font-bold text-muted uppercase">Platform</span></div>
              <p className="text-xs text-muted">Fixed in the contract. Nobody can raise it.</p>
            </div>
            <div className="p-4 rounded-panel border border-ignite/40 bg-grad-panel">
              <div className="font-display font-black text-2xl text-ignite">{bpsToPercent(s.destinationBps)} <span className="text-sm font-bold uppercase">{DESTS[dest].label}</span></div>
              <p className="text-xs text-muted">{DESTS[dest].text}. The creator picks this at launch.</p>
            </div>
          </div>
        </div>
        <p className="text-sm text-muted mt-5">Plus an optional creator tax of 0–{bpsToPercent(FEE.MAX_TAX_BPS)} on top, with its own destination, fixed at launch.</p>
        <p className="text-xs text-muted mt-1">Coins launched before October 2026 keep their original fee split, shown on each token&rsquo;s page.</p>
      </div>
    </section>
  );
}
```

- [ ] **Step 7: `EarnSection.tsx`**

```tsx
"use client";
// Two ways to earn: staking (paid in the coin's pair currency) and the token locker (yield while locked, LP
// position locks keep collecting fees). Reuses RewardsGrid for the live staking figures.
import { Gift, Lock, ArrowRight } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";
import { RewardsGrid } from "@/components/RewardsGrid";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

export function EarnSection({ chain }: { chain: ChainUiConfig }) {
  const subdomain = useSubdomain();
  return (
    <section className="border-t border-line py-14 md:py-16">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal>
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-gold mb-2 inline-flex items-center gap-1.5"><Gift size={13} /> Earn</div>
          <h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-8">Hold coins. <span className="text-gold">Get paid.</span></h2>
        </Reveal>
        <div className="grid md:grid-cols-2 gap-3 mb-6">
          <div className="p-5 rounded-panel border border-line bg-grad-panel">
            <Gift size={22} className="text-gold mb-2" />
            <h3 className="font-display font-bold uppercase tracking-wide mb-1">Staking</h3>
            <p className="text-sm text-muted mb-4">Stake a coin and earn its pair currency (ETH, USDG, …) from every trade, on coins whose fees go to stakers.</p>
            <Button href={featureHref("stake", chain.slug, subdomain)} variant="ghost" size="sm">Stake <ArrowRight size={14} /></Button>
          </div>
          <div className="p-5 rounded-panel border border-line bg-grad-panel">
            <Lock size={22} className="text-silver mb-2" />
            <h3 className="font-display font-bold uppercase tracking-wide mb-1">Token locker</h3>
            <p className="text-sm text-muted mb-4">Lock tokens, plain or vesting, and keep earning yield while they are locked. Lock Uniswap V3 and V4 LP positions and keep collecting their fees.</p>
            <Button href={featureHref("lock", chain.slug, subdomain)} variant="ghost" size="sm">Lock <ArrowRight size={14} /></Button>
          </div>
        </div>
        <RewardsGrid chain={chain} />
      </div>
    </section>
  );
}
```

- [ ] **Step 8: `ToolsGrid.tsx`**

Copy the tile markup from today's `VALUE_PROPS` render loop in `frontend/app/[chain]/page.tsx` (lines 256-288) into this component, with this list (order as given), `featureHref` links, and `calculator` as `/${chain.slug}/calculator`:

```tsx
"use client";
// The platform's tools as a tile grid. RWA has no route yet and renders as a non-link "coming soon" tile.
import { Landmark, Send, Droplet, Image as ImageIcon, Calculator, Trophy, Lock, Building2, type LucideIcon } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import { Reveal } from "@/components/ui/Reveal";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

const TOOLS: { icon: LucideIcon; title: string; desc: string; feature?: string }[] = [
  { icon: Landmark, title: "Swap & bridge", desc: "Bridge and swap from any chain, straight into any coin.", feature: "swap" },
  { icon: Send, title: "Multi-sender", desc: "Send tokens to many wallets in one transaction.", feature: "disperse" },
  { icon: Droplet, title: "LP pool", desc: "Add or remove liquidity and earn fees.", feature: "pool" },
  { icon: ImageIcon, title: "NFT launchpad", desc: "Mint fixed-price collections and trade them.", feature: "nft" },
  { icon: Calculator, title: "Profit calculator", desc: "Simulate your returns before you buy.", feature: "calculator" },
  { icon: Trophy, title: "Predictions", desc: "Bet on sports and markets.", feature: "bet" },
  { icon: Lock, title: "Token locker", desc: "Lock tokens and LP positions, earn while locked.", feature: "lock" },
  { icon: Building2, title: "RWA", desc: "Tokenize real-world assets. Coming soon." },
];

export function ToolsGrid({ chain }: { chain: ChainUiConfig }) {
  const subdomain = useSubdomain();
  return (
    <section className="border-t border-line py-14 md:py-16">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal><h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-8">Everything <span className="text-chrome">in one place.</span></h2></Reveal>
        <Reveal delayMs={80} className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {TOOLS.map((t) => {
            const inner = (
              <>
                <t.icon className="text-silver mb-1" size={26} strokeWidth={2} />
                <div className="font-display font-bold uppercase text-xs tracking-wide">{t.title}</div>
                <div className="text-[11px] text-muted leading-snug">{t.desc}</div>
              </>
            );
            if (!t.feature) return <div key={t.title} className="flex flex-col items-center text-center gap-1.5 p-4 rounded-panel border border-line bg-grad-panel opacity-70">{inner}</div>;
            const href = t.feature === "calculator" ? `/${chain.slug}/calculator` : featureHref(t.feature, chain.slug, subdomain);
            return (
              <a key={t.title} href={href} className="group flex flex-col items-center text-center gap-1.5 p-4 rounded-panel border border-line bg-grad-panel transition-all duration-300 hover:-translate-y-1 hover:border-silver hover:shadow-goldGlow">{inner}</a>
            );
          })}
        </Reveal>
      </div>
    </section>
  );
}
```

Check `frontend/lib/routes.ts` (`ALL_SUBDOMAINS` / feature list): if `bet` or `lock` is not a known feature there, use the path form `/${chain.slug}/bet` or `/${chain.slug}/lock` for that tile instead of `featureHref`.

- [ ] **Step 9: Typecheck and commit**

```bash
git add frontend/lib/home/feeRouting.ts frontend/lib/home/feeRouting.test.mts frontend/components/home/LaunchYourWay.tsx frontend/components/home/FeeRoutingDiagram.tsx frontend/components/home/EarnSection.tsx frontend/components/home/ToolsGrid.tsx
git commit -m "Home: Launch your way (eight options), where the fees go (contract constants, destination tabs), Earn (staking + locker), Tools grid"
```

---

### Task 8: Compose the page, remove old sections, verify

**Files:**
- Rewrite: `frontend/app/[chain]/page.tsx`
- Delete (only if unused elsewhere after the rewrite — check with a search): `frontend/components/FeeSplitBand.tsx`, `frontend/components/FairLaunchBand.tsx`, `frontend/components/FilterTabs.tsx`
- Modify: `docs/superpowers/specs/2026-10-14-home-page-rebuild-design.md` (record the deviations)

**Interfaces:** consumes everything above.

- [ ] **Step 1: Rewrite `page.tsx`**

```tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import { notFound, useParams, useRouter, useSearchParams } from "next/navigation";
import { BarChart3, ArrowRight } from "lucide-react";
import { getChainConfig } from "@/config/chains";
import { useLaunchesWithStats } from "@/hooks/useLaunchesWithStats";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useTvlStats } from "@/hooks/useTvlStats";
import { usePlatformStats } from "@/hooks/home/usePlatformStats";
import { useRecentTrades } from "@/hooks/home/useRecentTrades";
import { useWhitelistCounts } from "@/hooks/home/useWhitelistCounts";
import { TokenCard, TokenCardSkeleton } from "@/components/TokenCard";
import { Ticker } from "@/components/Ticker";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";
import { Button } from "@/components/ui/Button";
import { AnalyticsModal } from "@/components/AnalyticsModal";
import { HomeHero } from "@/components/home/HomeHero";
import { TrendingStrip } from "@/components/home/TrendingStrip";
import { Spotlight } from "@/components/home/Spotlight";
import { LiveTrades } from "@/components/home/LiveTrades";
import { BoardFilters } from "@/components/home/BoardFilters";
import { TokenTable } from "@/components/home/TokenTable";
import { LaunchYourWay } from "@/components/home/LaunchYourWay";
import { FeeRoutingDiagram } from "@/components/home/FeeRoutingDiagram";
import { EarnSection } from "@/components/home/EarnSection";
import { ToolsGrid } from "@/components/home/ToolsGrid";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { DEFAULT_BOARD_PARAMS, parseBoardParams, serializeBoardParams, type BoardParams } from "@/lib/home/boardParams";
import { boardPairs, filterLaunches } from "@/lib/home/filterLaunches";

const PAGE_STEP = 30;

export default function ChainListingPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { launches, isLoading, isError } = useLaunchesWithStats(chainConfig);
  const { data: wethPrices } = useTokenPrices([
    { address: chainConfig.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const ethUsd = wethPrices?.[chainConfig.wethAddress.toLowerCase()];
  const { data: stats } = usePlatformStats(chainConfig);
  const { trades } = useRecentTrades(chainConfig);
  const whitelistCounts = useWhitelistCounts(chainConfig, launches.filter((l) => l.version === 2).map((l) => l.id));
  const [analyticsOpen, setAnalyticsOpen] = useState(false);

  // Board state lives in the query string (shareable, survives a reload).
  const board: BoardParams = useMemo(() => parseBoardParams(new URLSearchParams(searchParams?.toString() ?? "")), [searchParams]);
  const setBoard = (p: BoardParams) => {
    const qs = serializeBoardParams(p);
    router.replace(qs ? `?${qs}#board` : `?#board`, { scroll: false });
  };

  const filtered = useMemo(() => filterLaunches(launches, board, Date.now()), [launches, board]);
  const pairs = useMemo(() => boardPairs(launches), [launches]);
  const launchesByAddress = useMemo(() => new Map(launches.map((l) => [l.token_address.toLowerCase(), l])), [launches]);

  const [shown, setShown] = useState(PAGE_STEP);
  useEffect(() => setShown(PAGE_STEP), [board]);
  const pageItems = filtered.slice(0, shown);

  // Same per-card LP data and platform totals as before, for the cards and the analytics modal.
  const tokenUsdPriceByAddress = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const l of launches) m.set(l.token_address.toLowerCase(), l.marketCapUsd != null ? l.marketCapUsd / PROJECT_SUPPLY : null);
    return m;
  }, [launches]);
  const { platformPoolTvlUsd, platformStakingTvlUsd, byAddress: tvlByAddress } = useTvlStats(chainConfig, launches, ethUsd, tokenUsdPriceByAddress);
  const totalMcUsd = useMemo(() => launches.reduce((s, l) => s + (l.marketCapUsd ?? 0), 0), [launches]);
  const tickerItems = useMemo(() => launches.slice(0, 20).map((l) => ({ symbol: l.symbol, change: l.change24h })), [launches]);

  return (
    <PageChrome>
      <Ticker items={tickerItems} />
      <Nav activeChainSlug={chainConfig.slug} />
      <main>
        <HomeHero chain={chainConfig} stats={stats} ethUsd={ethUsd} />
        <TrendingStrip chain={chainConfig} launches={launches} />
        <section className="max-w-6xl mx-auto px-4 pb-10 grid lg:grid-cols-2 gap-3">
          <Spotlight chain={chainConfig} launches={launches} whitelistCounts={whitelistCounts} ethUsd={ethUsd} />
          <LiveTrades chain={chainConfig} trades={trades} launchesByAddress={launchesByAddress} ethUsd={ethUsd} />
        </section>

        <section id="board" className="border-t border-line bg-bg-2/60 scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 py-10 md:py-14">
            <Reveal className="flex items-end justify-between gap-4 flex-wrap mb-6">
              <h2 className="font-display font-black uppercase text-2xl md:text-3xl leading-[0.95]">The board</h2>
              <div className="flex gap-2 flex-wrap">
                <button onClick={() => setAnalyticsOpen(true)} className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-extrabold border border-line text-muted hover:text-chrome hover:border-silver transition-colors">
                  <BarChart3 size={16} strokeWidth={2.5} /> Analytics
                </button>
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green" size="sm">＋ Start a new coin</Button>
              </div>
            </Reveal>
            <BoardFilters params={board} onChange={setBoard} pairs={pairs} count={filtered.length} />

            {isLoading && (
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => <TokenCardSkeleton key={i} />)}
              </div>
            )}
            {isError && <p role="alert" className="text-red-400">Couldn&apos;t load the board. Try again in a moment.</p>}
            {!isLoading && filtered.length === 0 && (
              <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
                <p className="text-muted mb-4">No coins match these filters.</p>
                <button onClick={() => setBoard({ ...DEFAULT_BOARD_PARAMS, view: board.view })} className="text-sm text-gold-lite hover:text-gold">Clear filters</button>
              </div>
            )}
            {pageItems.length > 0 && (board.view === "table" ? (
              <TokenTable chain={chainConfig} launches={pageItems} ethUsd={ethUsd} />
            ) : (
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                {pageItems.map((l) => (
                  <TokenCard key={l.id} chain={chainConfig} launch={l} wethUsdPrice={ethUsd}
                    tvl={tvlByAddress.get(l.token_address.toLowerCase())} whitelistCount={whitelistCounts.get(l.id)} />
                ))}
              </div>
            ))}
            {filtered.length > shown && (
              <div className="flex justify-center mt-6">
                <button onClick={() => setShown((n) => n + PAGE_STEP)} className="text-xs font-bold uppercase tracking-wide px-4 py-2 rounded-full border border-line text-muted hover:text-cream hover:border-silver">
                  Show more ({filtered.length - shown} left)
                </button>
              </div>
            )}
          </div>
        </section>

        <LaunchYourWay chain={chainConfig} />
        <FeeRoutingDiagram />
        <EarnSection chain={chainConfig} />
        <ToolsGrid chain={chainConfig} />

        <section className="border-t border-line text-center">
          <div className="max-w-6xl mx-auto px-4 py-16">
            <Reveal className="max-w-xl mx-auto">
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95] mb-4"><span className="text-chrome">Light the fuse.</span></h2>
              <div className="flex gap-3 justify-center flex-wrap">
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green">Launch a token <ArrowRight size={16} /></Button>
                <Button href={featureHref("swap", chainConfig.slug, subdomain)} variant="ghost">Swap</Button>
              </div>
            </Reveal>
          </div>
        </section>
      </main>

      <AnalyticsModal open={analyticsOpen} onClose={() => setAnalyticsOpen(false)} chain={chainConfig} wethUsdPrice={ethUsd}
        totalMcUsd={totalMcUsd} poolTvlUsd={platformPoolTvlUsd} stakingTvlUsd={platformStakingTvlUsd} />
    </PageChrome>
  );
}
```

If `useSearchParams` requires a Suspense boundary in this Next.js version (build error "useSearchParams() should be wrapped in a suspense boundary"), wrap the page body: rename the component to `ChainListingPageInner` and export `default function ChainListingPage() { return <Suspense fallback={null}><ChainListingPageInner /></Suspense>; }` importing `Suspense` from `react`.

- [ ] **Step 2: Remove unused components**

For each of `FeeSplitBand`, `FairLaunchBand`, `FilterTabs`: search the frontend (`Grep` for the component name in `frontend/app` and `frontend/components`). If the only remaining reference is its own file, delete the file. `RewardsGrid` stays (used by `EarnSection`).

- [ ] **Step 3: Record the deviations in the spec**

Append a section `## Changes made during planning` to `docs/superpowers/specs/2026-10-14-home-page-rebuild-design.md` listing: fourth counter "Graduated" instead of "Paid to holders" (reward currencies other than ETH have no ETH value in the database); live trades show the coin's current market cap; the spotlight and table show 7-day and all-time volume (the launch list has no 24 h volume); the pair filter lists the pairs used by coins on the board; recent trades come from a direct swaps query (no SQL function).

- [ ] **Step 4: Run all checks**

Run:
```bash
cd frontend && for t in lib/home/boardParams.test.mts lib/home/filterLaunches.test.mts lib/home/recentTrades.test.mts lib/home/spotlight.test.mts lib/home/feeRouting.test.mts lib/chainOrder.test.mts lib/feeModePill.test.mts; do npx tsx $t || exit 1; done
cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?
cd frontend && NODE_OPTIONS=--max-old-space-size=3072 npm run build
cd indexer && npm run -s test:launch
```
Expected: every test prints `all ok`/`ok`, `EXIT=0`, the build succeeds.

- [ ] **Step 5: Visual check**

Start the preview (`.claude/launch.json` entry `ignitionx-frontend-v2`), open `http://localhost:3000/4663`, and check at desktop width and at phone width (375 px):
- hero with four counters (dashes are expected locally only if the migration is not applied to the database; note which);
- trending strip scrolls sideways on phone;
- spotlight tabs switch the coin; live trades list rows and the size chips filter them;
- board tabs, every filter, sort, search, cards/table toggle, Show more, Clear filters; the URL updates and a reload keeps the state;
- Launch your way, fee diagram tabs, Earn, Tools links go to the right pages;
- no horizontal page scroll at 375 px; no console errors.
Take one desktop and one phone screenshot for the operator.

- [ ] **Step 6: Commit**

```bash
git add frontend/app/[chain]/page.tsx docs/superpowers/specs/2026-10-14-home-page-rebuild-design.md
git add -u frontend/components/FeeSplitBand.tsx frontend/components/FairLaunchBand.tsx frontend/components/FilterTabs.tsx
git commit -m "Home page rebuilt: hero with counters, trending strip, spotlight + live trades, filterable board (cards/table, Show more, state in the URL), Launch your way, fee routing, Earn, Tools; old V1-era sections removed"
```

(`git add -u` on a deleted file stages the deletion; skip a path whose file was kept.)
