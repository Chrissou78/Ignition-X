// Keeps public.daily_stats fresh — see migrations/2026-08-01-daily-stats.sql
// for why this exists. The live scheduler (refreshDailyStats, called from
// indexer.ts) only ever (re)computes TODAY's row per chain; once a UTC day
// ends its row is simply never touched again, which is fine — it's already
// a complete, final total by then. refreshDay() itself is also reused by
// backfillDailyStats.ts to fill in every day before this table existed.
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";

const PAGE_SIZE = 1000;

async function fetchAllRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return rows;
}

// dayStart/dayEnd are UTC day boundaries — callers own picking which day.
export async function refreshDay(cfg: (typeof chains)[number], chainRowId: number, dayStart: Date) {
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);

  const swaps = await fetchAllRows<{ launch_id: number; amount0: string; amount1: string }>((from, to) =>
    supabase
      .from("swaps")
      .select("launch_id, amount0, amount1")
      .eq("chain_id", chainRowId)
      .gte("timestamp", dayStart.toISOString())
      .lt("timestamp", dayEnd.toISOString())
      .range(from, to)
  );

  const launchIds = [...new Set(swaps.map((s) => s.launch_id))];
  const { data: launchRows } =
    launchIds.length > 0
      ? await supabase.from("launches").select("id, token_address").in("id", launchIds)
      : { data: [] as { id: number; token_address: string }[] };

  // Uniswap orders a pool's tokens by raw address, so which side is WETH is
  // decidable from the addresses alone — no on-chain read needed, same trick
  // frontend/hooks/useLaunchpadAnalytics.ts uses.
  const wethIsToken1 = new Map<number, boolean>();
  for (const l of launchRows ?? []) {
    wethIsToken1.set(l.id, BigInt(l.token_address) < BigInt(cfg.wethAddress));
  }

  let volumeWeth = 0;
  for (const s of swaps) {
    const raw = wethIsToken1.get(s.launch_id) ? s.amount1 : s.amount0;
    try {
      const v = BigInt(raw);
      volumeWeth += Number(v < 0n ? -v : v) / 1e18;
    } catch {
      // malformed row — skip rather than let one bad amount poison the sum
    }
  }

  const { count: launchCount } = await supabase
    .from("launches")
    .select("id", { count: "exact", head: true })
    .eq("chain_id", chainRowId)
    .gte("timestamp", dayStart.toISOString())
    .lt("timestamp", dayEnd.toISOString());

  const dayStr = dayStart.toISOString().slice(0, 10);
  const { error } = await supabase.from("daily_stats").upsert(
    {
      chain_id: chainRowId,
      day: dayStr,
      volume_weth: volumeWeth,
      trades: swaps.length,
      launches: launchCount ?? 0,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "chain_id,day" }
  );
  if (error) console.error(`[${cfg.slug}] daily_stats upsert failed for ${dayStr}:`, error);
}

function utcDayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

async function refreshChainToday(cfg: (typeof chains)[number]) {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) return;
  await refreshDay(cfg, chainRow.id, utcDayStart(new Date()));
}

export async function refreshDailyStats() {
  for (const cfg of chains) {
    try {
      await refreshChainToday(cfg);
    } catch (err) {
      console.error(`[${cfg.slug}] refreshDailyStats failed:`, err);
    }
  }
}
