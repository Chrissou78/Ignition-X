// The home page's four counters, from get_platform_stats (indexer/migrations/2026-10-14-platform-stats.sql).
// Until the operator has run that migration the call fails; the hook then returns null and the hero shows dashes.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { getChainRowId } from "@/lib/chainRowId";

export interface PlatformStats {
  coinsLaunched: number;
  coinsGraduated: number;
  volumeEth: number;
  traders: number;
}

export function usePlatformStats(chain: ChainUiConfig) {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["platformStats", chain.slug],
    queryFn: async (): Promise<PlatformStats | null> => {
      const chainId = await getChainRowId(queryClient, chain.slug);
      if (chainId == null) return null;
      const { data, error } = await supabase.rpc("get_platform_stats", { p_chain_id: chainId, p_weth: chain.wethAddress });
      if (error || !data || !data[0]) return null;
      const r = data[0] as { coins_launched: number | string; coins_graduated: number | string; volume_eth: number | string; traders: number | string };
      return {
        coinsLaunched: Number(r.coins_launched),
        coinsGraduated: Number(r.coins_graduated),
        volumeEth: Number(r.volume_eth),
        traders: Number(r.traders),
      };
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  return { data: q.data ?? null, isLoading: q.isLoading };
}
