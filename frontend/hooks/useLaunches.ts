import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { isV2Enabled } from "@/config/v2";
import { getLaunches, LaunchRow, LaunchListRow } from "@/lib/api";
import { isListedLaunch } from "@/lib/v2/listing";
import { supabase } from "@/lib/supabase";

// The longest a stealth window can be is an hour, so a timer set for the end of one is never far off; the
// browser's timer limit (about 24 days) is nowhere near it.
const STEALTH_REFETCH_SLACK_MS = 1_500;

export function useLaunches(chain: ChainUiConfig | undefined, knownChainId?: number) {
  const queryClient = useQueryClient();
  const queryKey = ["launches", chain?.slug];

  const query = useQuery<LaunchListRow[]>({
    queryKey,
    queryFn: () => getLaunches(chain!, undefined, knownChainId),
    enabled: !!chain,
    // Without this, react-query treats the list as stale immediately, so
    // every mount/window-refocus re-runs getLaunches()'s full 3-step
    // waterfall (chains lookup -> launches -> launch_metadata) even though
    // the realtime subscription below already keeps new launches patched
    // in between.
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!chain) return;
    const v2Enabled = isV2Enabled(chain.chainId);
    const timers: ReturnType<typeof setTimeout>[] = [];

    const channel = supabase
      .channel(`launches-${chain.slug}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "launches" },
        (payload) => {
          const row = payload.new as LaunchRow;
          // The subscription is table-wide, so it also delivers other chains' launches and, whatever the
          // site's V2 switch says, V2 rows. Apply the same rule the list query applies: with V2 off a V2 row
          // never appears, with it on a launch in its stealth window does not appear yet.
          if (!isListedLaunch(row, v2Enabled, Date.now())) {
            // A stealth launch that is not listed now should be once its window ends, which nothing else
            // would prompt (no new insert arrives for it), so refetch the list at that moment.
            if (v2Enabled && row.stealth_until) {
              const wait = Date.parse(row.stealth_until) - Date.now() + STEALTH_REFETCH_SLACK_MS;
              if (Number.isFinite(wait) && wait > 0) {
                timers.push(setTimeout(() => queryClient.invalidateQueries({ queryKey }), wait));
              }
            }
            return;
          }
          const newLaunch: LaunchListRow = {
            ...row,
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
      timers.forEach(clearTimeout);
      supabase.removeChannel(channel);
    };
  }, [chain?.slug]);

  return query;
}
