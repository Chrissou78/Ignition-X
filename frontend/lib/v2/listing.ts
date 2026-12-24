import { isV2Enabled, V2_CHAINS } from "../../config/v2";
import type { LaunchRow } from "../api";
import { isHiddenByStealth, stealthListFilter } from "./stealth";

// Which launches reach a list. The V2 indexer writes its rows into the same `launches` table as V1, and its
// backfill runs before the site flag is turned on, so a list that does nothing would show V2 rows to a site
// whose V2 switch is off. Two rules, one per state of the switch:
//   - switch off: a V2 row never appears (V1 behaves exactly as before the table held any V2 rows);
//   - switch on: V2 rows appear, except while their stealth window is open.
// The token page itself never goes through these: a direct link works in both states.

// A V2 row is recognised by `version`, and also by the missing pool contract (a V4 pool is only an id inside
// the PoolManager), because `version` does not exist as a column until the V2 migration has been applied and a
// query written for the switch-off state cannot select it.
export function isV2Row(row: Pick<LaunchRow, "version" | "pool_address">): boolean {
  return row.version === 2 || row.pool_address === null;
}

// The client-side twin of listFilter, for rows that arrive without going through a list query: a realtime
// insert, a cached list, a list built from another query's rows.
export function isListedLaunch(
  row: Pick<LaunchRow, "version" | "pool_address" | "stealth_until">,
  v2Enabled: boolean,
  now: number,
): boolean {
  if (!isV2Row(row)) return true;
  if (!v2Enabled) return false;
  return !isHiddenByStealth({ version: 2, stealth_until: row.stealth_until }, now);
}

// Applies the same rules to a launches query (before .limit(), so a page is never short of the rows a filter
// would have removed). `not pool_address is null` works before and after the migration, which is why it is
// the switch-off filter rather than `version = 1`. The builder's own type is dropped here on purpose: the two
// calls exist on every PostgREST filter builder, and generic typing for them is more noise than it prevents.
export function listFilter<Q>(query: Q, v2Enabled: boolean, now: number): Q {
  const q = query as unknown as { not: (c: string, op: string, v: unknown) => unknown; or: (f: string) => unknown };
  return (v2Enabled ? q.or(stealthListFilter(now)) : q.not("pool_address", "is", null)) as Q;
}

// The same rule for the server-side admin routes, which list across every chain: on if V2 is enabled on any.
export function isV2EnabledAnywhere(): boolean {
  return Object.keys(V2_CHAINS).some((id) => isV2Enabled(Number(id)));
}

// A degraded path (a retry without V2) is worth one line in the console, not one per request.
const warned = new Set<string>();
function warnOnce(key: string, message: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

// Runs a list query built by `run(v2Enabled)`. If the V2 switch is on but the V2 migration has not been applied to
// this database, the stealth filter names a column that does not exist and Postgres answers 42703; there can be no V2
// row or stealth window in that database either, so the query is run again as if the switch were off, rather than
// leaving a V1 list empty because of a V2 setting.
export async function withMigrationFallback<R extends { error: { code?: string } | null }>(
  run: (v2Enabled: boolean) => PromiseLike<R>,
  v2Enabled: boolean,
): Promise<R> {
  const first = await run(v2Enabled);
  if (v2Enabled && first.error?.code === "42703") {
    warnOnce("list-42703", "V2 is enabled but the V2 migration is not applied to this database (launches.stealth_until is missing); listing V1 launches only.");
    return run(false);
  }
  return first;
}

// Calls a leaderboard RPC that takes the trailing p_include_v2 (indexer/migrations/2026-10-09-v2-launches.sql).
// With the V2 switch off the argument is left out, so the call is the one V1 always made and the SQL default
// (false) leaves V2 rows out, before and after the migration. With it on, p_include_v2 = true is sent; a database
// without the migration has no such parameter (PostgREST PGRST202, or Postgres 42883) and the call is repeated
// without it, which is the V1-only answer.
export async function callWithIncludeV2<R extends { error: { code?: string } | null }>(
  run: (extra: { p_include_v2?: boolean }) => PromiseLike<R>,
  v2Enabled: boolean,
): Promise<R> {
  if (!v2Enabled) return run({});
  const first = await run({ p_include_v2: true });
  const code = first.error?.code;
  if (code === "PGRST202" || code === "42883") {
    warnOnce("rpc-include-v2", "V2 is enabled but the leaderboard functions have no p_include_v2 parameter yet (V2 migration not applied); showing V1 launches only.");
    return run({});
  }
  return first;
}

// The rule for the operator's own tools (admin lists, market builders): with the V2 switch off they see what
// they always saw, V1 rows only; with it on they see every row, a stealth launch included, because hiding a
// launch from the people who run the site would only get in the way of running it.
export function adminListFilter<Q>(query: Q): Q {
  if (isV2EnabledAnywhere()) return query;
  return (query as unknown as { not: (c: string, op: string, v: unknown) => unknown }).not("pool_address", "is", null) as Q;
}

// The holdings whose launch the list rule lets through, given the result of the query that asked which of their
// launches are listed (get_wallet_holdings knows nothing of V2 or stealth, so the wallet page asks separately).
// A failed query throws, so react-query retries it and keeps the last good list; read as "nothing is visible" it
// would hide every holding the wallet has, V1 ones included and with the V2 switch off too.
export function visibleHoldings<H extends { launch_id: number | string }>(
  holdings: H[],
  visible: { data: { id: number | string }[] | null; error: unknown },
): H[] {
  if (visible.error) throw visible.error;
  const ids = new Set((visible.data ?? []).map((r) => String(r.id)));
  return holdings.filter((h) => ids.has(String(h.launch_id)));
}
