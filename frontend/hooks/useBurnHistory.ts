import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUnits } from "viem";
import { supabase } from "@/lib/supabase";
import type { ChainUiConfig } from "@/config/chains";
import { getChainRowId } from "@/lib/chainRowId";
import { burnsFilter, requireChainRowId } from "@/lib/historyFilters";

export interface BurnEvent {
  burner: string;
  amount: number;
  txHash: string;
  timestamp: string;
}

export function useBurnHistory(chain: ChainUiConfig, launchId: number | undefined) {
  const queryClient = useQueryClient();
  return useQuery<BurnEvent[]>({
    queryKey: ["burnHistory", chain.slug, launchId],
    enabled: launchId !== undefined,
    queryFn: async () => {
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);
      const { data, error } = await supabase
        .from("token_burns")
        .select("burner, amount, tx_hash, timestamp")
        .match(burnsFilter(chainRowId, launchId as number))
        // Block timestamps are whole seconds and this chain mines several
        // blocks per second, so ordering on the timestamp leaves tied rows
        // in arbitrary order. See lib/chainOrder.ts.
        .order("block_number", { ascending: false })
        .order("log_index", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data ?? []).map((r) => ({
        burner: r.burner, amount: Number(formatUnits(BigInt(r.amount), 18)),
        txHash: r.tx_hash, timestamp: r.timestamp,
      }));
    },
  });
}
