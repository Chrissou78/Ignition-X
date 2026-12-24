"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LaunchRow } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import type { ChainUiConfig } from "@/config/chains";
import { getChainRowId } from "@/lib/chainRowId";
import { requireChainRowId, rewardEventsFilter } from "@/lib/historyFilters";
import { summarizeV2RewardEvents, type RewardEventRow, type V2RewardHistory } from "@/lib/v2/staking";

const WINDOW_DAYS = 30;
// A busy pool is harvested on every stake, unstake and claim, so the table can grow quickly; an APY needs the
// recent rate and the lifetime rate, not every row, and the newest rows are the ones that matter.
const MAX_ROWS = 5000;

export interface V2StakingRewards {
  /** The trailing 30 days: what a staker earns now. */
  recent: V2RewardHistory | null;
  /** The pool's whole life, so a rate exists even when the last month was quiet. */
  lifetime: V2RewardHistory | null;
}

// The rewards that reached a V2 launch's stakers, from the indexed `RewardNotified` events. This is a separate
// reader from V1's useStakingRewardHistory because the same table means something else for a V2 row: `weth_amount`
// holds the pair token's raw amount (not WETH), `reward_decimals` says how to format it, and `dest` tells the
// staking pool's payouts (0) from the creator vault's (1). V1's readers select none of those columns and format
// every row with formatEther, so a V2 row must never reach them. Nothing is read for a row with no database id
// (the dev preview).
export function useV2StakingRewards(chain: ChainUiConfig, row: LaunchRow | null | undefined) {
  const queryClient = useQueryClient();
  const launchId = row?.version === 2 && row.id > 0 ? row.id : undefined;
  const pairDecimals = row?.pair_decimals ?? 18;
  return useQuery<V2StakingRewards>({
    queryKey: ["v2-staking-rewards", chain.slug, launchId],
    enabled: launchId !== undefined,
    staleTime: 60_000,
    queryFn: async () => {
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);
      const { data, error } = await supabase
        .from("staking_reward_events")
        .select("weth_amount, reward_decimals, dest, timestamp")
        .match(rewardEventsFilter(chainRowId, launchId as number, 0))
        .order("block_number", { ascending: false })
        .order("log_index", { ascending: false })
        .limit(MAX_ROWS);
      if (error) throw error;
      const rows = (data ?? []) as RewardEventRow[];
      const now = Date.now();
      const since = now - WINDOW_DAYS * 86_400_000;
      return {
        recent: summarizeV2RewardEvents(rows.filter((r) => new Date(r.timestamp).getTime() >= since), pairDecimals, now),
        lifetime: summarizeV2RewardEvents(rows, pairDecimals, now),
      };
    },
  });
}
