// A tab opened before a deploy still runs the old build; when it navigates, it asks for script chunks the new build
// replaced, and the page crashes with "Loading chunk N failed" (ChunkLoadError). Reloading fetches the new build and
// fixes it, so the error pages do that once on their own instead of showing the crash. The last attempt's time is
// kept so a chunk that is really missing (not a deploy) cannot reload the page in a loop.

const KEY = "ix-stale-build-reload";
const MIN_GAP_MS = 30_000;

export function isStaleBuildError(error: { name?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.name === "ChunkLoadError") return true;
  return /Loading (CSS )?chunk [\w-]+ failed/i.test(error.message ?? "");
}

/** Whether a reload may be tried now, given the time of the last one (ms, or null when none). */
export function mayReload(lastAt: number | null, now: number): boolean {
  return lastAt === null || !(now - lastAt < MIN_GAP_MS);
}

/** Reloads the page once for a stale-build error. Returns true when it did, so the caller can render nothing. */
export function reloadOnStaleBuild(error: { name?: string; message?: string } | null | undefined): boolean {
  if (typeof window === "undefined" || !isStaleBuildError(error)) return false;
  try {
    const raw = window.sessionStorage.getItem(KEY);
    const last = raw === null ? null : Number(raw);
    if (!mayReload(Number.isFinite(last) ? last : null, Date.now())) return false;
    window.sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    // Storage blocked: reload anyway; without a record the worst case is one reload per crash, not a loop per render.
  }
  window.location.reload();
  return true;
}
