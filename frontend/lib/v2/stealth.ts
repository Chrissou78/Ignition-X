import type { LaunchRow } from "../api";

// A stealth launch (V2 only, at most 60 minutes) stays out of every public list until its window ends; the
// token page itself is never filtered, so a direct link works from the first second. A V1 row has no window,
// and a V2 row without one (null) is listed at once.
//
// `now` is in milliseconds. The window is half-open: hidden while now < stealth_until, listed at the instant it
// ends, so the list and the server-side filter below (stealth_until <= now) agree on the boundary.
export function isHiddenByStealth(row: Pick<LaunchRow, "version" | "stealth_until">, now: number): boolean {
  if (row.version !== 2 || !row.stealth_until) return false;
  const until = Date.parse(row.stealth_until);
  // A value that does not parse must not hide a launch forever.
  if (!Number.isFinite(until)) return false;
  return now < until;
}

// The PostgREST filter that keeps a stealth row out of a list query: no window, or a window that has ended. The
// `.or()` string is the same rule isHiddenByStealth applies to rows that reach the client another way (a
// realtime insert, a cached list).
export function stealthListFilter(now: number): string {
  return `stealth_until.is.null,stealth_until.lte.${new Date(now).toISOString()}`;
}

// How long to wait before refetching a list so a launch whose stealth window ends at `until` shows up: the time left
// plus a little slack (so the server's clock and ours do not leave the refetch a hair early). Null for a time that
// does not parse or has already passed, where there is nothing to wait for.
export const STEALTH_REFETCH_SLACK_MS = 1_500;
export function stealthRefetchDelay(until: string | null | undefined, now: number): number | null {
  if (!until) return null;
  const at = Date.parse(until);
  if (!Number.isFinite(at) || at <= now) return null;
  return at - now + STEALTH_REFETCH_SLACK_MS;
}
