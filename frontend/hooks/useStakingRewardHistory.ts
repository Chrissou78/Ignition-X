import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatEther, formatUnits } from "viem";
import { supabase } from "@/lib/supabase";
import type { ChainUiConfig } from "@/config/chains";
import { getChainRowId } from "@/lib/chainRowId";
import { requireChainRowId, rewardEventsFilter } from "@/lib/historyFilters";

// V1 launches only. For an Ignition X V2 row the weth_amount column holds the pair token's raw amount, and the table
// also carries the creator vault's payouts (dest 1), so these readers (which format every row as WETH) must not be
// given one: the V2 staking panel reads its rewards with hooks/v2/useV2StakingRewards.ts instead.
const WINDOW_DAYS = 30;

export interface StakingRewardHistory {
  totalWeth: number; // human units
  totalTokenRewards: number; // human units, project-token decimals applied
  windowDays: number; // actual days of history found (<= WINDOW_DAYS), not a fixed constant
  eventCount: number;
}

// Real historical reward inflow for a launch's staking pool, over a
// trailing (up to) 30-day window — see indexer/migrations/2026-08-06-
// staking-reward-events.sql. This is the only way to get a rate (needed
// for APY) rather than a single instantaneous on-chain snapshot; a pool's
// pendingRewards()/wethPerTokenStored() are cumulative totals, not a speed.
export function useStakingRewardHistory(chain: ChainUiConfig, launchId: number | undefined, tokenDecimals: number) {
  const queryClient = useQueryClient();
  return useQuery<StakingRewardHistory | null>({
    queryKey: ["stakingRewardHistory", chain.slug, launchId],
    enabled: launchId !== undefined,
    staleTime: 60_000,
    queryFn: async () => {
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);
      const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from("staking_reward_events")
        .select("weth_amount, token_to_rewards, timestamp")
        .match(rewardEventsFilter(chainRowId, launchId as number))
        .gte("timestamp", since)
        // Oldest first in true chain order — see lib/chainOrder.ts.
        .order("block_number", { ascending: true })
        .order("log_index", { ascending: true });
      if (error) throw error;
      if (!data || data.length === 0) return null;

      const totalWethWei = data.reduce((sum, r) => sum + BigInt(r.weth_amount), 0n);
      const totalTokenWei = data.reduce((sum, r) => sum + BigInt(r.token_to_rewards), 0n);
      const oldest = new Date(data[0].timestamp).getTime();
      // Floor of 1 day — a pool with only a few hours of history would
      // otherwise extrapolate an absurd APY from dividing by a near-zero
      // window (the UI flags a short window as low-confidence separately).
      const windowDays = Math.max(1, (Date.now() - oldest) / 86_400_000);

      return {
        totalWeth: Number(formatEther(totalWethWei)),
        totalTokenRewards: Number(formatUnits(totalTokenWei, tokenDecimals)),
        windowDays,
        eventCount: data.length,
      };
    },
  });
}

export interface StakingRewardLifetime {
  /** WETH that actually reached stakers, over the pool's whole life. */
  totalWeth: number;
  /** Project tokens that actually reached stakers. Already post-split. */
  totalTokenRewards: number;
  /** Days from the first indexed distribution to now. */
  lifetimeDays: number;
  eventCount: number;
}

/**
 * Every reward that has ever REACHED STAKERS, from the indexed
 * RewardNotified events.
 *
 * This is the authoritative figure for an APY, and it is better than
 * FeeLocker's lifetime to-staking totals in two ways that both mattered:
 *
 *  - RewardNotified is emitted ONLY on the path where rewards are actually
 *    credited. When totalStaked is zero, notifyReward returns early and
 *    forwards the whole amount to treasury, emitting RewardSentToTreasury
 *    instead. FeeLocker's counter still increments for those, so using it
 *    counted rewards no staker ever received.
 *  - tokenToRewards is already net of stakerShareBps, so there is nothing to
 *    scale and no chance of applying that split twice or not at all.
 *
 * The trade-off is that this depends on the indexer having captured the
 * events. The caller cross-checks against FeeLocker and prefers whichever is
 * trustworthy — see StakingPanel.
 */
export function useStakingRewardLifetime(chain: ChainUiConfig, launchId: number | undefined, tokenDecimals: number) {
  const queryClient = useQueryClient();
  return useQuery<StakingRewardLifetime | null>({
    queryKey: ["stakingRewardLifetime", chain.slug, launchId],
    enabled: launchId !== undefined,
    staleTime: 60_000,
    queryFn: async () => {
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);
      // No time filter at all — that is the whole point.
      const { data, error } = await supabase
        .from("staking_reward_events")
        .select("weth_amount, token_to_rewards, timestamp")
        .match(rewardEventsFilter(chainRowId, launchId as number))
        .order("block_number", { ascending: true })
        .order("log_index", { ascending: true });
      if (error) throw error;
      if (!data || data.length === 0) return null;

      const totalWethWei = data.reduce((sum, r) => sum + BigInt(r.weth_amount), 0n);
      const totalTokenWei = data.reduce((sum, r) => sum + BigInt(r.token_to_rewards), 0n);
      const oldest = new Date(data[0].timestamp).getTime();

      return {
        totalWeth: Number(formatEther(totalWethWei)),
        totalTokenRewards: Number(formatUnits(totalTokenWei, tokenDecimals)),
        // Floor of a day, same reasoning as the window above.
        lifetimeDays: Math.max(1, (Date.now() - oldest) / 86_400_000),
        eventCount: data.length,
      };
    },
  });
}
