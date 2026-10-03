import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";

export interface TrendingStats {
  totalVolumeWeth: number;
  totalTrades: number;
  athMcapEth: number; // ETH-market-cap terms, same convention as candles — multiply by a live ETH/USD rate for USD
  // Wallets holding at least a millionth of supply, NOT every wallet with a
  // non-zero balance — see migrations/2026-08-15-koth-real-holders-and-
  // recency.sql for why (one token showed 41,041 "holders" who between them
  // held 0.02% of the supply, and that alone decided Top Ignitor).
  holderCount: number;
  totalBurned: number; // human-readable token units (18 decimals already applied)
  // Last seven whole days, so half the Top Ignitor score can reflect what is
  // trading now rather than what once did.
  volume7dWeth: number;
  trades7d: number;
}

// Backs the Top Ignitor trending score and the project/builder leaderboards — one
// aggregate RPC covering every launch on the chain at once instead of a
// per-launch fetch. See migrations/2026-08-05-launch-trending-stats.sql and
// 2026-08-06-trending-stats-add-burns.sql.
export function useTrendingStats(chainId: number | undefined) {
  return useQuery<Map<number, TrendingStats>>({
    queryKey: ["trendingStats", chainId],
    enabled: chainId !== undefined,
    // All-time aggregates barely move minute to minute — no need to poll
    // like the 24h stats do.
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_launch_trending_stats", { p_chain_id: chainId });
      if (error) throw error;
      const map = new Map<number, TrendingStats>();
      for (const r of data ?? []) {
        map.set(r.launch_id, {
          totalVolumeWeth: Number(r.total_volume_weth),
          totalTrades: Number(r.total_trades),
          athMcapEth: Number(r.ath_mcap_eth),
          holderCount: Number(r.holder_count),
          totalBurned: Number(r.total_burned_wei) / 1e18,
          volume7dWeth: Number(r.volume_7d_weth ?? 0),
          trades7d: Number(r.trades_7d ?? 0),
        });
      }
      return map;
    },
  });
}
