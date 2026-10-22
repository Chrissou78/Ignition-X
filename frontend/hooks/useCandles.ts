import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import type { ChainUiConfig } from "@/config/chains";
import { getChainRowId } from "@/lib/chainRowId";
import { candlesFilter, requireChainRowId } from "@/lib/historyFilters";

export type CandleInterval = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
export const CANDLE_INTERVALS: CandleInterval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];

export interface CandleRow {
  bucketStart: number; // epoch ms
  // ETH-denominated market cap (price-per-token-in-ETH * PROJECT_SUPPLY) —
  // see migrations/2026-08-02-candles.sql for why. Multiply by a live
  // ETH/USD rate at render time for a USD figure.
  open: number;
  high: number;
  low: number;
  close: number;
  volumeWeth: number;
  tradeCount: number;
}

// Bounds how much history one query pulls back regardless of a token's
// total trade count — same idea as lib/api.ts's SWAP_FETCH_CAP, but this
// table is precomputed, so even the max case is one small indexed query,
// not a raw-row pagination loop. Picking a coarser interval naturally shows
// more calendar time in the same row budget, same as any real charting tool.
const MAX_CANDLES = 1500;

export function useCandles(chain: ChainUiConfig | undefined, launchId: number | undefined, interval: CandleInterval) {
  const queryClient = useQueryClient();
  return useQuery<CandleRow[]>({
    queryKey: ["candles", chain?.slug, launchId, interval],
    enabled: launchId !== undefined && chain !== undefined,
    // Candles land within a few seconds of a new swap (indexer.ts calls
    // upsert_candle inline as it discovers each swap) — polling here is
    // simpler than a dedicated realtime channel and plenty fresh for a chart.
    refetchInterval: 15_000,
    queryFn: async () => {
      const slug = (chain as ChainUiConfig).slug;
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, slug), slug);
      const { data, error } = await supabase
        .from("candles")
        .select("bucket_start, open, high, low, close, volume_weth, trade_count")
        .match(candlesFilter(chainRowId, launchId as number, interval))
        .order("bucket_start", { ascending: false })
        .limit(MAX_CANDLES);
      if (error) throw error;
      return (data ?? [])
        .map((r) => ({
          bucketStart: new Date(r.bucket_start).getTime(),
          open: Number(r.open),
          high: Number(r.high),
          low: Number(r.low),
          close: Number(r.close),
          volumeWeth: Number(r.volume_weth),
          tradeCount: r.trade_count,
        }))
        // Fetched newest-first so LIMIT keeps the most recent rows, then
        // flipped back to chronological order for the chart.
        .reverse();
    },
  });
}
