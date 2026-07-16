import { useQuery } from "@tanstack/react-query";
import { formatUnits } from "viem";
import { supabase } from "@/lib/supabase";

export interface BurnEvent {
  burner: string;
  amount: number;
  txHash: string;
  timestamp: string;
}

export function useBurnHistory(launchId: number | undefined) {
  return useQuery<BurnEvent[]>({
    queryKey: ["burnHistory", launchId],
    enabled: launchId !== undefined,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("token_burns")
        .select("burner, amount, tx_hash, timestamp")
        .eq("launch_id", launchId)
        .order("timestamp", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data ?? []).map((r) => ({
        burner: r.burner, amount: Number(formatUnits(BigInt(r.amount), 18)),
        txHash: r.tx_hash, timestamp: r.timestamp,
      }));
    },
  });
}
