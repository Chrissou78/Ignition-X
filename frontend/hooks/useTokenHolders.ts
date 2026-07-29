import { useEffect, useId } from "react";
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
  const instanceId = useId(); // unique per mounted component using this hook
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
        // r.balance is the raw on-chain balance (18 decimals) — must convert
        // to human-readable token units before comparing against
        // PROJECT_SUPPLY, or the percentage is off by a factor of 1e18.
        percentage: (Number(r.balance) / 1e18 / PROJECT_SUPPLY) * 100,
      }));
    },
  });

  useEffect(() => {
    if (launchId === undefined) return;

    // Channel name now includes instanceId so two components watching the
    // same launchId (e.g. TopHoldersMini + the full Holders tab) each get
    // their own channel instead of colliding on a shared, already-subscribed one.
    // token_balances is the accurate ledger now (see the 2026-07-29 migration
    // — built from every ERC20 Transfer, not just swaps), so that's what to
    // watch for live updates. INSERT covers a wallet's first-ever transfer
    // for this token, UPDATE covers every balance change after that.
    const channel = supabase
      .channel(`holders-balances-${launchId}-${instanceId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "token_balances", filter: `launch_id=eq.${launchId}` },
        () => {
          queryClient.invalidateQueries({ queryKey });
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "token_balances", filter: `launch_id=eq.${launchId}` },
        () => {
          queryClient.invalidateQueries({ queryKey });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [launchId, projectTokenIsToken0, limit, instanceId]);

  return query;
}
