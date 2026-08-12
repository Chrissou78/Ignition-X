// Shared candle math + live incremental updater — see migrations/2026-08-02-
// candles.sql for the table/RPC this writes to and why it exists. Used both
// from the main indexing loop (indexer.ts, one swap at a time, as it's
// discovered) and from backfillCandles.ts (bulk, in-memory, for history
// that predates this table).
import type { SupabaseClient } from "@supabase/supabase-js";

export const INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
export type Interval = (typeof INTERVALS)[number];

const INTERVAL_MS: Record<Interval, number> = {
  "1m": 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 3600_000,
  "4h": 4 * 3600_000,
  "1d": 86_400_000,
};

// All intervals align to UTC epoch boundaries (floor division works
// directly for all six since none of them needs calendar-aware month/DST
// handling — even "1d" is just a fixed 86,400,000ms UTC day).
export function bucketStartMs(tsMs: number, interval: Interval): number {
  const width = INTERVAL_MS[interval];
  return Math.floor(tsMs / width) * width;
}

// Precision-safe tick->price (same formula as frontend/lib/uniswapMath.ts's
// tickToPrice) — duplicated rather than imported since the indexer is a
// separate package with its own build, not sharing frontend's lib folder.
export function tickToPrice(tick: number, projectTokenIsToken0: boolean): number {
  const priceToken1PerToken0 = Math.pow(1.0001, tick);
  return projectTokenIsToken0 ? priceToken1PerToken0 : 1 / priceToken1PerToken0;
}

export const PROJECT_SUPPLY = 1_000_000_000;

// One swap can move the price and/or count as volume across all six
// interval granularities at once — this is the live, incremental path
// (called once per swap as the indexer discovers it), as opposed to
// backfillCandles.ts's bulk in-memory aggregation over full history.
export async function updateCandlesForSwap(
  supabase: SupabaseClient,
  params: {
    chainId: number;
    launchId: number;
    projectTokenIsToken0: boolean;
    tick: number;
    amount0: bigint;
    amount1: bigint;
    timestampMs: number;
    isFeeLiquidation: boolean;
    txHash: string;
    logIndex: number;
  }
) {
  const { chainId, launchId, projectTokenIsToken0, tick, amount0, amount1, timestampMs, isFeeLiquidation, txHash, logIndex } = params;
  const priceEthMcap = tickToPrice(tick, projectTokenIsToken0) * PROJECT_SUPPLY;

  const wethRaw = projectTokenIsToken0 ? amount1 : amount0;
  const wethVolume = isFeeLiquidation ? 0 : Number(wethRaw < 0n ? -wethRaw : wethRaw) / 1e18;
  const tradeCountDelta = isFeeLiquidation ? 0 : 1;

  // All six intervals in ONE call, keyed on the swap's (tx_hash, log_index).
  // The indexer commits its block cursor only at the end of a pass, so any
  // failure mid-pass makes the next pass re-read the same blocks — and the
  // old per-interval upsert_candle was unconditionally additive, so every
  // retry added this swap's volume again (measured at 4.19x on launch 17).
  // See migrations/2026-08-13-candle-idempotency.sql.
  const buckets = INTERVALS.map((interval) => ({
    interval,
    bucket_start: new Date(bucketStartMs(timestampMs, interval)).toISOString(),
  }));

  const { error } = await supabase.rpc("apply_swap_to_candles", {
    p_chain_id: chainId,
    p_launch_id: launchId,
    p_price: priceEthMcap,
    p_volume_weth: wethVolume,
    p_trade_count_delta: tradeCountDelta,
    p_tx_hash: txHash,
    p_log_index: logIndex,
    p_buckets: buckets,
  });
  if (error) console.error(`apply_swap_to_candles failed for launch ${launchId}:`, error);
}
