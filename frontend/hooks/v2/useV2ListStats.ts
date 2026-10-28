import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { isV2Enabled } from "@/config/v2";
import { supabase } from "@/lib/supabase";
import { getChainRowId } from "@/lib/chainRowId";
import { requireChainRowId } from "@/lib/historyFilters";
import { mapV2ListStats, V2_LIST_HOURLY_WINDOW_MS, type V2CandleDbRow, type V2ListStat } from "@/lib/v2/listStats";

// Market cap (ETH) and 24h change for every V2 launch on a list page, from the indexer's candles: one query for the
// last two days of hourly candles, and, only for launches that had no trade in that window, one for their newest
// daily candle. Nothing is sent without the V2 switch or without a V2 row in the list, so V1 pages are untouched.
// Rows with a negative id (the dev preview's synthetic ones) are not in the database and are skipped.
export function useV2ListStats(chain: ChainUiConfig | undefined, launches: { id: number; version?: 1 | 2; timestamp?: string }[] | undefined) {
  const queryClient = useQueryClient();
  const ids = (launches ?? []).filter((l) => l.version === 2 && l.id > 0).map((l) => l.id).sort((a, b) => a - b);
  return useQuery<Map<number, V2ListStat>>({
    queryKey: ["v2ListStats", chain?.slug, ids.join(",")],
    enabled: !!chain && isV2Enabled(chain.chainId) && ids.length > 0,
    queryFn: async () => {
      const slug = (chain as ChainUiConfig).slug;
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, slug), slug);
      const now = Date.now();
      const since = new Date(now - V2_LIST_HOURLY_WINDOW_MS).toISOString();
      const { data: hourly, error } = await supabase
        .from("candles")
        .select("launch_id, bucket_start, close, open")
        .eq("chain_id", chainRowId)
        .eq("interval", "1h")
        .in("launch_id", ids)
        .gte("bucket_start", since)
        .order("bucket_start", { ascending: false })
        .limit(5000);
      if (error) throw error;
      const have = new Set((hourly ?? []).map((r: V2CandleDbRow) => r.launch_id));
      const missing = ids.filter((id) => !have.has(id));
      let daily: V2CandleDbRow[] = [];
      if (missing.length > 0) {
        const res = await supabase
          .from("candles")
          .select("launch_id, bucket_start, close")
          .eq("chain_id", chainRowId)
          .eq("interval", "1d")
          .in("launch_id", missing)
          .order("bucket_start", { ascending: false })
          .limit(1000);
        if (res.error) throw res.error;
        daily = (res.data ?? []) as V2CandleDbRow[];
      }
      // When each launch went live, so one younger than a day shows its change since launch (lib/v2/listStats.ts).
      const launchedAt = new Map<number, number>();
      for (const l of launches ?? []) if (l.version === 2 && l.timestamp) launchedAt.set(l.id, Date.parse(l.timestamp));
      return mapV2ListStats((hourly ?? []) as V2CandleDbRow[], daily, now, launchedAt);
    },
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
}
