import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { getLaunches, LaunchRow, LaunchListRow } from "@/lib/api";
import { supabase } from "@/lib/supabase";

export function useLaunches(chain: ChainUiConfig | undefined) {
  const queryClient = useQueryClient();
  const queryKey = ["launches", chain?.slug];

  const query = useQuery<LaunchListRow[]>({
    queryKey,
    queryFn: () => getLaunches(chain!),
    enabled: !!chain,
  });

  useEffect(() => {
    if (!chain) return;

    const channel = supabase
      .channel(`launches-${chain.slug}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "launches" },
        (payload) => {
          const newLaunch: LaunchListRow = {
            ...(payload.new as LaunchRow),
            launch_metadata: null, // realtime insert has no metadata join yet; refetch will backfill it
            fee_locker_positions: null, // same — the join (and its staking_pool_address) isn't set up yet this early either
          };
          queryClient.setQueryData<LaunchListRow[]>(queryKey, (old) =>
            old ? [newLaunch, ...old] : [newLaunch]
          );
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [chain?.slug]);

  return query;
}
