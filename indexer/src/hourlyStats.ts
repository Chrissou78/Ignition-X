// Keeps public.hourly_stats fresh — see migrations/2026-08-02-hourly-stats.sql
// for why this exists. The live scheduler (refreshHourlyStats, called from
// indexer.ts) only ever (re)computes the CURRENT + PREVIOUS UTC hour per
// chain (the previous hour is re-touched too so a swap that lands right at
// an hour boundary, slightly delayed indexer-side, still gets counted) and
// prunes rows older than PRUNE_AFTER_MS — this table only backs a rolling
// 24h view, unlike daily_stats which is a permanent historical record.
// refreshHour() itself is also reused by backfillHourlyStats.ts.
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";

const PAGE_SIZE = 1000;
const HOUR_MS = 3600_000;
const PRUNE_AFTER_MS = 48 * HOUR_MS; // generous double the 24h window this table actually serves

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

// hourStart is a UTC hour boundary — callers own picking which hour.
export async function refreshHour(cfg: (typeof chains)[number], chainRowId: number, hourStart: Date) {
  const hourEnd = new Date(hourStart.getTime() + HOUR_MS);

  const swaps = await fetchAllRows<{ launch_id: number; amount0: string; amount1: string }>((from, to) =>
    supabase
      .from("swaps")
      .select("launch_id, amount0, amount1")
      .eq("chain_id", chainRowId)
      .gte("timestamp", hourStart.toISOString())
      .lt("timestamp", hourEnd.toISOString())
      .range(from, to)
  );

  const launchIds = [...new Set(swaps.map((s) => s.launch_id))];
  const { data: launchRows } =
    launchIds.length > 0
      ? await supabase.from("launches").select("id, token_address, pool_address").in("id", launchIds)
      : { data: [] as { id: number; token_address: string; pool_address: string | null }[] };

  // Uniswap orders a pool's tokens by raw address, so which side is WETH is
  // decidable from the addresses alone — same trick dailyStats.ts and
  // frontend/hooks/useLaunchpadAnalytics.ts both use.
  const wethIsToken1 = new Map<number, boolean>();
  // A V2 launch (no pool contract) may not trade against WETH at all; its swap
  // rows carry their own ETH value (swaps.volume_eth), summed separately below.
  const v2LaunchIds = new Set<number>();
  for (const l of launchRows ?? []) {
    if (l.pool_address === null) v2LaunchIds.add(l.id);
    else wethIsToken1.set(l.id, BigInt(l.token_address) < BigInt(cfg.wethAddress));
  }

  let volumeWeth = 0;
  for (const s of swaps) {
    if (v2LaunchIds.has(s.launch_id)) continue;
    const raw = wethIsToken1.get(s.launch_id) ? s.amount1 : s.amount0;
    try {
      const v = BigInt(raw);
      volumeWeth += Number(v < 0n ? -v : v) / 1e18;
    } catch {
      // malformed row — skip rather than let one bad amount poison the sum
    }
  }
  // Only reached once a V2 swap exists, so a V1-only database is never asked
  // for the V2 column.
  if (v2LaunchIds.size > 0) {
    const v2Swaps = await fetchAllRows<{ volume_eth: number | string | null }>((from, to) =>
      supabase
        .from("swaps")
        .select("volume_eth")
        .eq("chain_id", chainRowId)
        .in("launch_id", [...v2LaunchIds])
        .gte("timestamp", hourStart.toISOString())
        .lt("timestamp", hourEnd.toISOString())
        .range(from, to)
    );
    for (const s of v2Swaps) volumeWeth += Number(s.volume_eth ?? 0) || 0;
  }

  const { count: launchCount } = await supabase
    .from("launches")
    .select("id", { count: "exact", head: true })
    .eq("chain_id", chainRowId)
    .gte("timestamp", hourStart.toISOString())
    .lt("timestamp", hourEnd.toISOString());

  const { error } = await supabase.from("hourly_stats").upsert(
    {
      chain_id: chainRowId,
      hour: hourStart.toISOString(),
      volume_weth: volumeWeth,
      trades: swaps.length,
      launches: launchCount ?? 0,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "chain_id,hour" }
  );
  if (error) console.error(`[${cfg.slug}] hourly_stats upsert failed for ${hourStart.toISOString()}:`, error);
}

function utcHourStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()));
}

async function refreshChainRecentHours(cfg: (typeof chains)[number]) {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) return;

  const currentHour = utcHourStart(new Date());
  const previousHour = new Date(currentHour.getTime() - HOUR_MS);
  await refreshHour(cfg, chainRow.id, previousHour);
  await refreshHour(cfg, chainRow.id, currentHour);

  const pruneBefore = new Date(Date.now() - PRUNE_AFTER_MS).toISOString();
  const { error } = await supabase.from("hourly_stats").delete().eq("chain_id", chainRow.id).lt("hour", pruneBefore);
  if (error) console.error(`[${cfg.slug}] hourly_stats prune failed:`, error);
}

export async function refreshHourlyStats() {
  for (const cfg of chains) {
    try {
      await refreshChainRecentHours(cfg);
    } catch (err) {
      console.error(`[${cfg.slug}] refreshHourlyStats failed:`, err);
    }
  }
}
