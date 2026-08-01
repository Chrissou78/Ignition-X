import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export type AnalyticsPeriod = "daily" | "monthly" | "all";

export interface AnalyticsBucket {
  start: number; // epoch ms
  volumeUsd: number;
  trades: number;
  launches: number;
}

export interface LaunchpadAnalytics {
  volumeUsd: number;
  trades: number;
  launches: number;
  buckets: AnalyticsBucket[];
  /** Always false now — every period reads a pre-aggregated table (hourly_stats/daily_stats), never raw swap rows. Kept for API compatibility with AnalyticsModal's existing truncation notice. */
  truncated: boolean;
}

// Bucket width and count are chosen per period so every view renders a
// comparable-looking chart: hourly across a day, daily across a month or
// the platform's whole history.
function bucketPlan(period: AnalyticsPeriod, earliest: number) {
  const now = Date.now();
  if (period === "daily") return { width: 3600_000, start: now - 24 * 3600_000 };
  if (period === "monthly") return { width: 86_400_000, start: now - 30 * 86_400_000 };
  const span = Math.max(now - earliest, 86_400_000);
  // Aim for ~30 bars regardless of how long the launchpad has existed.
  const width = Math.max(86_400_000, Math.ceil(span / 30 / 86_400_000) * 86_400_000);
  return { width, start: now - Math.ceil(span / width) * width };
}

function emptyResult(): LaunchpadAnalytics {
  return { volumeUsd: 0, trades: 0, launches: 0, buckets: [], truncated: false };
}

// Reads the pre-aggregated hourly_stats table (see get_hourly_stats RPC and
// indexer/src/hourlyStats.ts) instead of paging every raw swap/launch row
// from the last 24h and aggregating them client-side — that live scan was
// the one analytics view still slow enough to feel like "shows nothing"
// rather than "still loading" once monthly/all-time were already moved to
// the equivalent daily_stats table. The indexer refreshes the current +
// previous hour every few minutes, so this is at most a few minutes stale.
async function fetchDaily(chainRowId: number, wethUsdPrice: number | undefined): Promise<LaunchpadAnalytics> {
  const since = Date.now() - 24 * 3600_000;

  const { data, error } = await supabase.rpc("get_hourly_stats", {
    p_chain_id: chainRowId,
    p_since: new Date(since).toISOString(),
  });
  if (error) throw error;
  const hourRows = (data ?? []) as { hour: string; volume_weth: number; trades: number; launches: number }[];

  const { width, start } = bucketPlan("daily", since);
  const bucketCount = Math.max(1, Math.ceil((Date.now() - start) / width));
  const buckets: AnalyticsBucket[] = Array.from({ length: bucketCount }, (_, i) => ({
    start: start + i * width,
    volumeUsd: 0,
    trades: 0,
    launches: 0,
  }));
  const indexFor = (ms: number) => {
    const i = Math.floor((ms - start) / width);
    return i >= 0 && i < buckets.length ? i : -1;
  };

  let volumeUsd = 0;
  let trades = 0;
  let launches = 0;
  for (const r of hourRows) {
    const usd = Number(r.volume_weth) * (wethUsdPrice ?? 0);
    volumeUsd += usd;
    trades += r.trades;
    launches += r.launches;
    const i = indexFor(new Date(r.hour).getTime());
    if (i >= 0) {
      buckets[i].volumeUsd += usd;
      buckets[i].trades += r.trades;
      buckets[i].launches += r.launches;
    }
  }

  return { volumeUsd, trades, launches, buckets, truncated: false };
}

async function fetchFromDailyStats(
  period: "monthly" | "all",
  chainRowId: number,
  wethUsdPrice: number | undefined
): Promise<LaunchpadAnalytics> {
  const sinceStr =
    period === "monthly"
      ? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
      : "1970-01-01";

  const { data, error } = await supabase.rpc("get_daily_stats", { p_chain_id: chainRowId, p_since: sinceStr });
  if (error) throw error;
  const dayRows = (data ?? []) as { day: string; volume_weth: number; trades: number; launches: number }[];

  const earliest = dayRows.length ? new Date(`${dayRows[0].day}T00:00:00Z`).getTime() : Date.now() - 86_400_000;
  const { width, start } = bucketPlan(period, earliest);
  const bucketCount = Math.max(1, Math.ceil((Date.now() - start) / width));
  const buckets: AnalyticsBucket[] = Array.from({ length: bucketCount }, (_, i) => ({
    start: start + i * width,
    volumeUsd: 0,
    trades: 0,
    launches: 0,
  }));
  const indexFor = (ms: number) => {
    const i = Math.floor((ms - start) / width);
    return i >= 0 && i < buckets.length ? i : -1;
  };

  let volumeUsd = 0;
  let trades = 0;
  let launches = 0;
  for (const r of dayRows) {
    const usd = Number(r.volume_weth) * (wethUsdPrice ?? 0);
    volumeUsd += usd;
    trades += r.trades;
    launches += r.launches;
    const i = indexFor(new Date(`${r.day}T00:00:00Z`).getTime());
    if (i >= 0) {
      buckets[i].volumeUsd += usd;
      buckets[i].trades += r.trades;
      buckets[i].launches += r.launches;
    }
  }

  return { volumeUsd, trades, launches, buckets, truncated: false };
}

export function useLaunchpadAnalytics(
  chain: ChainUiConfig | undefined,
  period: AnalyticsPeriod,
  wethUsdPrice: number | undefined,
  enabled = true
) {
  return useQuery<LaunchpadAnalytics>({
    queryKey: ["launchpadAnalytics", chain?.slug, period, wethUsdPrice ? Math.round(wethUsdPrice) : null],
    enabled: Boolean(chain && enabled),
    staleTime: period === "daily" ? 60_000 : 5 * 60_000,
    queryFn: async () => {
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain!.slug).single();
      if (!chainRow) return emptyResult();

      if (period === "daily") return fetchDaily(chainRow.id, wethUsdPrice);
      return fetchFromDailyStats(period, chainRow.id, wethUsdPrice);
    },
  });
}
