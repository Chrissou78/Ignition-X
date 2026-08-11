import { useQuery } from "@tanstack/react-query";
import { formatEther, formatUnits } from "viem";
import { supabase } from "@/lib/supabase";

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
export function useStakingRewardHistory(launchId: number | undefined, tokenDecimals: number) {
  return useQuery<StakingRewardHistory | null>({
    queryKey: ["stakingRewardHistory", launchId],
    enabled: launchId !== undefined,
    staleTime: 60_000,
    queryFn: async () => {
      const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from("staking_reward_events")
        .select("weth_amount, token_to_rewards, timestamp")
        .eq("launch_id", launchId as number)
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
