import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { getLaunches, LaunchRow } from "@/lib/api";
import { supabase } from "@/lib/supabase";

export function useLaunches(chain: ChainUiConfig) {
  const queryClient = useQueryClient();
  const queryKey = ["launches", chain.slug];

  const query = useQuery<LaunchRow[]>({
    queryKey,
    queryFn: () => getLaunches(chain),
  });

  useEffect(() => {
    const channel = supabase
      .channel(`launches-${chain.slug}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "launches" },
        (payload) => {
          const newLaunch = payload.new as LaunchRow;
          queryClient.setQueryData<LaunchRow[]>(queryKey, (old) =>
            old ? [newLaunch, ...old] : [newLaunch]
          );
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [chain.slug]);

  return query;
}
