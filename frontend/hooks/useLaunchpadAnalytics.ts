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
  /** True when the swap history was truncated by the row cap (see MAX_ROWS). Always false for monthly/all — those read the pre-aggregated table, never raw swap rows. */
  truncated: boolean;
}

const PAGE_SIZE = 1000; // PostgREST's default per-request cap
const MAX_ROWS = 50_000; // hard stop so a pathological page loop can't run forever

// Pages through a Supabase select until exhausted or MAX_ROWS is hit —
// PostgREST caps each response at 1000 rows, so a single .limit() would
// silently under-count volume on any chain with real activity. Only used
// for the "daily" (last 24h) view now — Monthly/All-time read the small,
// pre-aggregated daily_stats table instead (see get_daily_stats RPC),
// which is what actually made those two views usable: re-paging through
// EVERY swap/launch row ever recorded, every time the modal opened, was
// slow enough on a chain with real history to read as "shows nothing"
// rather than "still loading."
async function fetchAllRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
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

async function fetchDaily(wethAddress: string, chainRowId: number, wethUsdPrice: number | undefined): Promise<LaunchpadAnalytics> {
  const since = Date.now() - 24 * 3600_000;
  const sinceIso = new Date(since).toISOString();

  const launchRes = await fetchAllRows<{ id: number; timestamp: string }>((from, to) =>
    supabase
      .from("launches")
      .select("id, timestamp")
      .eq("chain_id", chainRowId)
      .gte("timestamp", sinceIso)
      .order("timestamp", { ascending: true })
      .range(from, to)
  );

  // Uniswap orders a pool's tokens by raw address — need every launch's
  // token_address (not just ones from the last 24h) to decode older swaps
  // that still fall in this window.
  const { data: allLaunches } = await supabase
    .from("launches")
    .select("id, token_address")
    .eq("chain_id", chainRowId);

  const swapRes = await fetchAllRows<{ launch_id: number; amount0: string; amount1: string; timestamp: string }>((from, to) =>
    supabase
      .from("swaps")
      .select("launch_id, amount0, amount1, timestamp")
      .eq("chain_id", chainRowId)
      .gte("timestamp", sinceIso)
      .order("timestamp", { ascending: true })
      .range(from, to)
  );

  // Uniswap orders a pool's tokens by raw address, so which side is WETH is
  // decidable from the addresses alone — no per-pool on-chain read.
  const wethIsToken1 = new Map<number, boolean>();
  for (const l of allLaunches ?? []) {
    wethIsToken1.set(l.id, BigInt(l.token_address) < BigInt(wethAddress));
  }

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
  for (const s of swapRes.rows) {
    const raw = wethIsToken1.get(s.launch_id) ? s.amount1 : s.amount0;
    let weth = 0;
    try {
      const v = BigInt(raw);
      weth = Number(v < 0n ? -v : v) / 1e18;
    } catch {
      continue;
    }
    const usd = weth * (wethUsdPrice ?? 0);
    volumeUsd += usd;
    trades += 1;
    const i = indexFor(new Date(s.timestamp).getTime());
    if (i >= 0) {
      buckets[i].volumeUsd += usd;
      buckets[i].trades += 1;
    }
  }

  let launches = 0;
  for (const l of launchRes.rows) {
    launches += 1;
    const i = indexFor(new Date(l.timestamp).getTime());
    if (i >= 0) buckets[i].launches += 1;
  }

  return { volumeUsd, trades, launches, buckets, truncated: swapRes.truncated };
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

      if (period === "daily") return fetchDaily(chain!.wethAddress, chainRow.id, wethUsdPrice);
      return fetchFromDailyStats(period, chainRow.id, wethUsdPrice);
    },
  });
}
