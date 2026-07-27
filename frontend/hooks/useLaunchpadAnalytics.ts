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
  /** True when the swap history was truncated by the row cap (see MAX_ROWS). */
  truncated: boolean;
}

const PAGE_SIZE = 1000; // PostgREST's default per-request cap
const MAX_ROWS = 50_000; // hard stop so "all time" can't page forever

// Pages through a Supabase select until exhausted or MAX_ROWS is hit —
// PostgREST caps each response at 1000 rows, so a single .limit() would
// silently under-count volume on any chain with real activity.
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

function periodStart(period: AnalyticsPeriod): number | null {
  if (period === "daily") return Date.now() - 24 * 3600_000;
  if (period === "monthly") return Date.now() - 30 * 86_400_000;
  return null; // all time
}

// Bucket width and count are chosen per period so every view renders a
// comparable-looking chart: hourly across a day, daily across a month.
function bucketPlan(period: AnalyticsPeriod, earliest: number) {
  const now = Date.now();
  if (period === "daily") return { width: 3600_000, start: now - 24 * 3600_000 };
  if (period === "monthly") return { width: 86_400_000, start: now - 30 * 86_400_000 };
  const span = Math.max(now - earliest, 86_400_000);
  // Aim for ~30 bars regardless of how long the launchpad has existed.
  const width = Math.max(86_400_000, Math.ceil(span / 30 / 86_400_000) * 86_400_000);
  return { width, start: now - Math.ceil(span / width) * width };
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
    staleTime: 60_000,
    queryFn: async () => {
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain!.slug).single();
      if (!chainRow) return { volumeUsd: 0, trades: 0, launches: 0, buckets: [], truncated: false };

      const since = periodStart(period);
      const sinceIso = since ? new Date(since).toISOString() : null;

      const launchRes = await fetchAllRows<{ id: number; token_address: string; timestamp: string }>(
        (from, to) => {
          let q = supabase
            .from("launches")
            .select("id, token_address, timestamp")
            .eq("chain_id", chainRow.id);
          // Launch counts are period-scoped, but the token_address of every
          // launch is still needed to decode swaps from older tokens — so
          // this stays unfiltered and the period filter is applied below.
          return q.order("timestamp", { ascending: true }).range(from, to);
        }
      );

      const swapRes = await fetchAllRows<{ launch_id: number; amount0: string; amount1: string; timestamp: string }>(
        (from, to) => {
          let q = supabase
            .from("swaps")
            .select("launch_id, amount0, amount1, timestamp")
            .eq("chain_id", chainRow.id);
          if (sinceIso) q = q.gte("timestamp", sinceIso);
          return q.order("timestamp", { ascending: true }).range(from, to);
        }
      );

      // Uniswap orders a pool's tokens by raw address, so which side is WETH
      // is decidable from the addresses alone — no per-pool on-chain read.
      const wethIsToken1 = new Map<number, boolean>();
      for (const l of launchRes.rows) {
        wethIsToken1.set(l.id, BigInt(l.token_address) < BigInt(chain!.wethAddress));
      }

      const earliest = launchRes.rows.length
        ? new Date(launchRes.rows[0].timestamp).getTime()
        : Date.now() - 86_400_000;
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
      for (const s of swapRes.rows) {
        // The WETH leg is the real trade size; the token leg is denominated
        // in whatever arbitrary supply that token chose.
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
        const ms = new Date(l.timestamp).getTime();
        if (since !== null && ms < since) continue;
        launches += 1;
        const i = indexFor(ms);
        if (i >= 0) buckets[i].launches += 1;
      }

      return { volumeUsd, trades, launches, buckets, truncated: swapRes.truncated };
    },
  });
}
