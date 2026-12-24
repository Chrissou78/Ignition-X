import { useEffect, useId } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { chains } from "@/config/chains";

// Every chain's Uniswap V4 PoolManager: it custodies all V4 pool tokens, so it is the launch's liquidity, never a
// holder. get_token_holders excludes only Robinhood Chain's (hard-coded in the 2026-10-09 migration), which put
// Elysium's pool at the top of its holders; dropping all of them here covers every chain whatever the migration.
const POOL_MANAGERS = new Set(chains.map((c) => c.v4PoolManager.toLowerCase()).filter((a) => a !== "0x0000000000000000000000000000000000000000"));

export interface HolderRow {
  address: string;
  amount: number; // human-readable token balance (18 decimals already applied)
  percentage: number;
}

// Small enough to come back almost instantly; the full `limit` is then
// fetched right behind it and replaces this once it lands (see queryFn).
const FIRST_FETCH_LIMIT = 50;

function mapHolderRow(r: any): HolderRow {
  const amount = Number(r.balance) / 1e18;
  return {
    address: r.address,
    amount,
    // Must convert to human-readable token units before comparing against
    // PROJECT_SUPPLY, or the percentage is off by a factor of 1e18.
    percentage: (amount / PROJECT_SUPPLY) * 100,
  };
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
    // Realtime (below) keeps this current between mounts/focus events, so a
    // plain remount doesn't need to redo the full RPC every time.
    staleTime: 30_000,
    queryFn: async () => {
      const fetchLimit = async (n: number) => {
        const { data, error } = await supabase.rpc("get_token_holders", {
          p_launch_id: launchId,
          p_project_token_is_token0: projectTokenIsToken0,
          p_limit: n,
        });
        if (error) throw error;
        return (data ?? []).filter((r: { address: string }) => !POOL_MANAGERS.has(String(r.address).toLowerCase())).map(mapHolderRow);
      };

      // Small batch first for an instant first paint, same idea as
      // useTradesHistory's FIRST_PAGE_SIZE — only worth doing when the
      // caller actually wants more than that small batch anyway.
      if (limit > FIRST_FETCH_LIMIT) {
        const first = await fetchLimit(FIRST_FETCH_LIMIT);
        queryClient.setQueryData<HolderRow[]>(queryKey, first);
      }

      return fetchLimit(limit);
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
    //
    // A balance change can shuffle rank/cross the `limit` cutoff, so unlike
    // trades this can't just be patched in place — it needs a real re-run
    // of the ranked RPC. Debounced-by-nature: invalidateQueries just marks
    // it stale, react-query coalesces this with whatever's already in flight.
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

    // Same sleep/resume safety net as useTradesHistory — force a resync
    // when the tab becomes visible again rather than trusting the realtime
    // channel's reconnect (or the browser's own focus event) alone.
    const handleVisible = () => {
      if (document.visibilityState === "visible") {
        queryClient.invalidateQueries({ queryKey });
      }
    };
    document.addEventListener("visibilitychange", handleVisible);

    return () => {
      supabase.removeChannel(channel);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [launchId, projectTokenIsToken0, limit, instanceId]);

  return query;
}
