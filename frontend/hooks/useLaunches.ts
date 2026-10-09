import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { isV2Enabled } from "@/config/v2";
import { getLaunches, LaunchRow, LaunchListRow } from "@/lib/api";
import { isListedLaunch } from "@/lib/v2/listing";
import { stealthRefetchDelay } from "@/lib/v2/stealth";
import { supabase } from "@/lib/supabase";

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

    // A launch in its stealth window is left out of the list, and nothing would bring it back when the window ends
    // (no new row arrives for it), so one timer is kept for the soonest window end the list knows about: it
    // refetches the list, then looks for the next one. Only ever one timer; a sooner end replaces a later one.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let armedAt = Infinity;
    function armFor(untilMs: number) {
      const wait = stealthRefetchDelay(new Date(untilMs).toISOString(), Date.now());
      if (wait === null || untilMs >= armedAt) return;
      if (timer) clearTimeout(timer);
      armedAt = untilMs;
      timer = setTimeout(async () => {
        timer = undefined;
        armedAt = Infinity;
        await queryClient.invalidateQueries({ queryKey });
        if (!cancelled) void armForSoonestHidden();
      }, wait);
    }
    // The soonest stealth_until still in the future, on this chain when its row id is known (one tiny query). A
    // database without the V2 columns answers with an error, which just means nothing is hidden.
    async function armForSoonestHidden() {
      let q = supabase
        .from("launches")
        .select("stealth_until")
        .gt("stealth_until", new Date().toISOString())
        .order("stealth_until", { ascending: true })
        .limit(1);
      if (knownChainId !== undefined) q = q.eq("chain_id", knownChainId);
      const { data, error } = await q;
      if (cancelled || error || !data || data.length === 0) return;
      const until = Date.parse(String((data[0] as { stealth_until: string }).stealth_until));
      if (Number.isFinite(until)) armFor(until);
    }
    if (v2Enabled) void armForSoonestHidden();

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
            if (v2Enabled && row.stealth_until) armFor(Date.parse(row.stealth_until));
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
      cancelled = true;
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [chain?.slug, knownChainId]);

  return query;
}
