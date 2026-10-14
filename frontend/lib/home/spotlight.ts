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
