// One-time backfill for public.candles (see migrations/2026-08-02-candles.sql)
// — the live updater in candles.ts (wired into indexer.ts's swap loop) only
// builds candles going forward from whenever it started running, so every
// swap that happened before this table existed needs walking once here.
//
// Unlike the live path (one upsert_candle RPC call per swap per interval),
// this aggregates ALL of a launch's swap history in memory first and then
// does one bulk upsert per interval — calling the RPC per historical swap
// would mean tens of thousands of round trips for an active token instead
// of a handful of batched upserts.
import "dotenv/config";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { INTERVALS, type Interval, bucketStartMs, tickToPrice, PROJECT_SUPPLY } from "./candles.js";

const SWAP_PAGE_SIZE = 1000;

interface CandleAccum {
  open: number;
  high: number;
  low: number;
  close: number;
  volumeWeth: number;
  tradeCount: number;
}

async function fetchAllSwaps(launchId: number) {
  const rows: { tick: number; amount0: string; amount1: string; timestamp: string; is_fee_liquidation: boolean; tx_hash: string; log_index: number }[] = [];
  for (let offset = 0; ; offset += SWAP_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("swaps")
      .select("tick, amount0, amount1, timestamp, is_fee_liquidation, tx_hash, log_index")
      .eq("launch_id", launchId)
      .order("timestamp", { ascending: true })
      .range(offset, offset + SWAP_PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < SWAP_PAGE_SIZE) break;
  }
  return rows;
}

async function backfillLaunch(chainId: number, launchId: number, wethAddress: string, tokenAddress: string) {
  const swaps = await fetchAllSwaps(launchId);
  if (swaps.length === 0) return 0;

  const projectTokenIsToken0 = BigInt(tokenAddress) < BigInt(wethAddress);

  // One accumulator map per interval — chronological order (swaps fetched
  // ascending) means each bucket's running open/close stay correct just by
  // processing in order, same merge logic upsert_candle does in SQL.
  const buckets: Record<Interval, Map<number, CandleAccum>> = {
    "1m": new Map(), "5m": new Map(), "15m": new Map(), "1h": new Map(), "4h": new Map(), "1d": new Map(),
  };

  for (const s of swaps) {
    const priceEthMcap = tickToPrice(s.tick, projectTokenIsToken0) * PROJECT_SUPPLY;
    const a0 = BigInt(s.amount0);
    const a1 = BigInt(s.amount1);
    const wethRaw = projectTokenIsToken0 ? a1 : a0;
    const wethVolume = s.is_fee_liquidation ? 0 : Number(wethRaw < 0n ? -wethRaw : wethRaw) / 1e18;
    const tradeCountDelta = s.is_fee_liquidation ? 0 : 1;
    const tsMs = new Date(s.timestamp).getTime();

    for (const interval of INTERVALS) {
      const key = bucketStartMs(tsMs, interval);
      const map = buckets[interval];
      const existing = map.get(key);
      if (!existing) {
        map.set(key, { open: priceEthMcap, high: priceEthMcap, low: priceEthMcap, close: priceEthMcap, volumeWeth: wethVolume, tradeCount: tradeCountDelta });
      } else {
        existing.high = Math.max(existing.high, priceEthMcap);
        existing.low = Math.min(existing.low, priceEthMcap);
        existing.close = priceEthMcap;
        existing.volumeWeth += wethVolume;
        existing.tradeCount += tradeCountDelta;
      }
    }
  }

  let rowCount = 0;
  for (const interval of INTERVALS) {
    const rows = Array.from(buckets[interval].entries()).map(([bucketMs, c]) => ({
      chain_id: chainId,
      launch_id: launchId,
      interval,
      bucket_start: new Date(bucketMs).toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume_weth: c.volumeWeth,
      trade_count: c.tradeCount,
      updated_at: new Date().toISOString(),
    }));
    rowCount += rows.length;
    // Chunked — Supabase/PostgREST caps request body size, and a token with
    // years of 1m candles could otherwise be tens of thousands of rows in
    // one request.
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const { error } = await supabase.from("candles").upsert(chunk, { onConflict: "launch_id,interval,bucket_start" });
      if (error) throw error;
    }
  }
  // Mark every swap folded in above as applied, so the live indexer's
  // apply_swap_to_candles treats them as already counted and never re-adds
  // them. Without this the repair would be undone by the next re-read of
  // those blocks — see migrations/2026-08-13-candle-idempotency.sql.
  const eventKeys = swaps.map((s) => ({ tx_hash: s.tx_hash, log_index: s.log_index }));
  for (let i = 0; i < eventKeys.length; i += 500) {
    const { error } = await supabase
      .from("candle_swap_events")
      .upsert(eventKeys.slice(i, i + 500), { onConflict: "tx_hash,log_index", ignoreDuplicates: true });
    if (error) throw error;
  }

  return rowCount;
}

async function main() {
  for (const cfg of chains) {
    const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
    if (!chainRow) {
      console.log(`[${cfg.slug}] no chain row yet, skipping`);
      continue;
    }
    const { data: launches } = await supabase
      .from("launches")
      .select("id, token_address")
      .eq("chain_id", chainRow.id)
      // V1 launches only: this prices against WETH by address order, which is
      // meaningless for a V2 pool; V2 candles are built by v2/ingest.ts.
      .not("pool_address", "is", null);
    if (!launches || launches.length === 0) {
      console.log(`[${cfg.slug}] no launches yet, nothing to backfill`);
      continue;
    }
    for (const l of launches) {
      try {
        const count = await backfillLaunch(chainRow.id, l.id, cfg.wethAddress, l.token_address);
        console.log(`[${cfg.slug}] launch ${l.id}: backfilled ${count} candle row(s) across ${INTERVALS.length} intervals`);
      } catch (err) {
        console.error(`[${cfg.slug}] launch ${l.id}: backfill failed:`, err);
      }
    }
  }
  console.log("Backfill complete.");
}

main();
