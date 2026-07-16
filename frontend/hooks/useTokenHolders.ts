import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";

export interface HolderRow {
  address: string;
  percentage: number;
}

export function useTokenHolders(
  launchId: number | undefined,
  projectTokenIsToken0: boolean,
  limit = 20
) {
  const queryClient = useQueryClient();
  const queryKey = ["holders", launchId, projectTokenIsToken0, limit];

  const query = useQuery<HolderRow[]>({
    queryKey,
    enabled: launchId !== undefined,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_token_holders", {
        p_launch_id: launchId,
        p_project_token_is_token0: projectTokenIsToken0,
        p_limit: limit,
      });
      if (error) throw error;
      return (data ?? []).map((r: any) => ({
        address: r.address,
        percentage: (Number(r.balance) / PROJECT_SUPPLY) * 100,
      }));
    },
  });

  // Holders are derived from swaps, so any new swap row landing in Supabase
  // should invalidate this query — this makes the holders list update live
  // instead of waiting on Blockscout's own lagging indexer.
  useEffect(() => {
    if (launchId === undefined) return;

    const channel = supabase
      .channel(`holders-swaps-${launchId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "swaps", filter: `launch_id=eq.${launchId}` },
        () => {
          queryClient.invalidateQueries({ queryKey });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [launchId, projectTokenIsToken0, limit]);

  return query;
}
