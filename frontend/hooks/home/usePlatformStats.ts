// The home page's four counters. They come from /api/platform-stats, which runs get_platform_stats
// (indexer/migrations/2026-10-14-platform-stats.sql) once a minute on the server and shares the result: the function
// aggregates every swap and takes seconds, so calling it from each browser made every visitor wait. Null (dashes in
// the hero) when the server has no value yet.
import { useQuery } from "@tanstack/react-query";
import type { ChainUiConfig } from "@/config/chains";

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
      const res = await fetch(`/api/platform-stats?chain=${encodeURIComponent(chain.routeSlug)}`);
      if (!res.ok) return null;
      const json = (await res.json()) as { stats: PlatformStats | null };
      return json.stats;
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  return { data: q.data ?? null, isLoading: q.isLoading };
}
