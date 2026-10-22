import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { formatEther, formatUnits } from "viem";
import { supabase } from "@/lib/supabase";
import { feeLockerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { getChainRowId } from "@/lib/chainRowId";
import { requireChainRowId } from "@/lib/historyFilters";

// Everything this pool has EVER been paid, read straight off FeeLocker rather
// than from indexed events.
//
// Why not reuse useStakingRewardHistory: that reads a 30-day window of
// RewardNotified rows, so a pool whose distributions all happened earlier — or
// whose events predate the indexer tracking them at all — looks like it has
// never earned anything, and no rate can be shown. FeeLocker keeps running
// totals per position on-chain (`totalTokenClaimedToStaking`,
// `totalWethClaimedToStaking`), which are complete by construction, have no
// window, and cannot be missing because of an indexing gap.
//
// The trade-off is the other direction: lifetime totals describe the pool's
// average over its whole life, not what it is earning this week. That makes
// them the right basis for a pool-level rate and the wrong one for "what am I
// earning right now" — which is why the staker rate still uses the window.

export interface PoolLifetimeRewards {
  /** Project tokens sent to the staking pool over its whole life, human units. */
  tokenToStaking: number;
  /** WETH sent to the staking pool over its whole life, human units. */
  wethToStaking: number;
  /** Project tokens burned over the pool's life. Subtracted from supply to
   *  get circulating — the burn is permanent, so counting it in the market
   *  cap understates every rate measured against it, and the gap only
   *  widens as more is burned. */
  tokenBurned: number;
  /** Days since the launch — the period the totals above accumulated over. */
  ageDays: number;
  /** How many times FeeLocker has distributed. Zero means genuinely nothing yet. */
  claimCount: number;
  /** The FeeLocker position id, so callers can read the position directly
   *  (see usePoolAccruedFees) without re-querying the launch row. */
  positionId: string;
  /** The Uniswap NFT token id. Distinct from positionId above, and the
   *  one usePoolAccruedFees needs — see the note on its argument. */
  nftTokenId: string;
  /** The Uniswap V3 POOL, for reading the price off slot0.
   *
   *  Named unambiguously because the ambiguity was a real bug: StakingPanel
   *  passed its own `poolAddress` — the StakingPool — to usePoolPrice, which
   *  calls slot0() on it. A StakingPool has no slot0, so the read reverted,
   *  the price came back null, and the APY hit its `!tokenPriceInWeth` gate
   *  and returned null for EVERY pool on the site. */
  uniswapPoolAddress: `0x${string}`;
}

export function usePoolLifetimeRewards(
  chain: ChainUiConfig,
  launchId: number | string | undefined,
  tokenDecimals: number
) {
  const queryClient = useQueryClient();
  // position_id ties the launch to its FeeLocker position; timestamp gives the
  // period the lifetime totals accumulated over.
  const { data: launchRow } = useQuery({
    queryKey: ["launchPosition", chain.slug, launchId],
    enabled: launchId !== undefined,
    staleTime: Infinity,
    queryFn: async () => {
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);
      const { data, error } = await supabase
        .from("launches")
        .select("position_id, timestamp, pool_address, nft_token_id")
        .eq("chain_id", chainRowId)
        .eq("id", Number(launchId))
        .single();
      if (error) throw error;
      return data as {
        position_id: string | number | null;
        timestamp: string;
        pool_address: string;
        nft_token_id: string | number;
      };
    },
  });

  const { data: stats } = useReadContract({
    address: chain.feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "getPositionStats",
    // A V2 launch has no FeeLocker position (position_id is null), and BigInt(null) throws, so the read is
    // skipped for it and the hook reports no data, as it does for a launch with no stats yet.
    args: launchRow?.position_id != null ? [BigInt(launchRow.position_id)] : undefined,
    chainId: chain.chainId,
    query: { enabled: launchRow?.position_id != null },
  });

  if (!launchRow || !stats) return { data: null as PoolLifetimeRewards | null };

  // Positional decode — see the ordering note on getPositionStats in
  // config/abis.ts, which was wrong before it was checked against mainnet.
  const [totalTokenBurned, , totalTokenToStaking, totalWethToStaking, , claimCount] = stats as readonly bigint[];

  const launchedAt = new Date(launchRow.timestamp).getTime();
  // Floor of one day: a pool a few hours old would otherwise annualise its
  // first distribution into an absurd figure.
  const ageDays = Math.max(1, (Date.now() - launchedAt) / 86_400_000);

  return {
    data: {
      tokenToStaking: Number(formatUnits(totalTokenToStaking, tokenDecimals)),
      tokenBurned: Number(formatUnits(totalTokenBurned, tokenDecimals)),
      wethToStaking: Number(formatEther(totalWethToStaking)),
      ageDays,
      claimCount: Number(claimCount),
      positionId: String(launchRow.position_id),
      nftTokenId: String(launchRow.nft_token_id),
      uniswapPoolAddress: launchRow.pool_address as `0x${string}`,
    } satisfies PoolLifetimeRewards,
  };
}
