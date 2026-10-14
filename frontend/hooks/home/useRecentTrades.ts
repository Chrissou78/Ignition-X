// Polls the latest swaps across all coins on the chain. Rows of hidden or still-stealthy launches are filtered out
// by the page (it keeps only trades whose token is on the board).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { getChainRowId } from "@/lib/chainRowId";
import { mapRecentTrade, type HomeTrade, type RecentSwapRow } from "@/lib/home/recentTrades";

const LIMIT = 60;

export function useRecentTrades(chain: ChainUiConfig) {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["homeRecentTrades", chain.slug],
    queryFn: async (): Promise<HomeTrade[]> => {
      const chainId = await getChainRowId(queryClient, chain.slug);
      if (chainId == null) return [];
      const { data, error } = await supabase
        .from("swaps")
        .select(
          "launch_id, wallet, amount0, amount1, tx_hash, timestamp, block_number, log_index, is_fee_liquidation, fee_platform, fee_base, fee_tax, snipe_tax_tokens, volume_eth, launches ( token_address, symbol, version, token_is_currency0, pair_decimals )",
        )
        .eq("chain_id", chainId)
        .eq("is_fee_liquidation", false)
        .order("block_number", { ascending: false })
        .order("log_index", { ascending: false })
        .limit(LIMIT);
      if (error) throw error;
      return ((data ?? []) as unknown as RecentSwapRow[])
        .map((r) => mapRecentTrade(r, chain.wethAddress))
        .filter((t): t is HomeTrade => t !== null);
    },
    staleTime: 10_000,
    refetchInterval: 15_000,
  });
  return { trades: q.data ?? [], isLoading: q.isLoading, isError: q.isError };
}
