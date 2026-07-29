// Cross-chain swaps take real time (bridging alone is often 10s of seconds
// to minutes) — without this, closing the tab or reloading mid-swap loses
// all visibility into it, even though the swap itself is still happening
// on-chain. LI.FI's `resumeRoute` can pick a route back up given the route
// object itself (not just an id), so persisting that object across reloads
// is what actually makes "follow the state of it" survive a refresh.
//
// Route/LiFiStep/Execution fields are all plain strings/numbers (no bigint),
// confirmed against @lifi/types — a plain JSON.stringify/parse round-trips
// them safely, no custom serializer needed.
import type { RouteExtended } from "@lifi/sdk";

const STORAGE_KEY = "hoodxchange.lifi.pendingRoute";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface PersistedRoute {
  route: RouteExtended;
  savedAt: number;
}

export function savePendingRoute(route: RouteExtended) {
  if (typeof window === "undefined") return;
  try {
    const payload: PersistedRoute = { route, savedAt: Date.now() };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // best-effort — a storage quota/serialization failure shouldn't break the swap itself
  }
}

export function clearPendingRoute() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(STORAGE_KEY);
}

export function loadPendingRoute(): RouteExtended | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: PersistedRoute = JSON.parse(raw);
    if (!parsed.savedAt || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      clearPendingRoute();
      return null;
    }
    return parsed.route;
  } catch {
    clearPendingRoute();
    return null;
  }
}

export function isRouteDone(route: RouteExtended): boolean {
  return route.steps.every((s) => s.execution?.status === "DONE");
}
