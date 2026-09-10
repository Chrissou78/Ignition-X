import { useMemo } from "react";
import { useReadContract, useSimulateContract } from "wagmi";
import { formatEther, formatUnits, maxUint128, zeroAddress } from "viem";
import { feeLockerAbi, positionManagerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";

// Fees this pool has ALREADY EARNED but nobody has claimed yet.
//
// This is the number the APY was missing. Both existing sources needed a
// distribution to have happened first: useStakingRewardHistory reads
// RewardNotified rows, and FeeLocker's lifetime totals only move on
// collectAndDistribute. So a pool that had traded for a week and earned real
// fees still reported "needs at least one reward distribution" — which is
// true of the DATA and false of the pool, and it is what made the estimate
// impossible to show on exactly the launches people were asking about.
//
// Uniswap V3 accrues fees inside the position continuously. They are readable
// without any state change by static-calling collect() with max amounts,
// which is precisely what FeeLocker itself calls when it distributes — so
// this reads the same quantity it would hand out, before it hands it out.
//
// positions().tokensOwed0/1 is deliberately NOT used: those only update when
// the position is touched, so on a position nobody has poked they read zero
// while real fees sit in it.

export interface PoolAccruedFees {
  /** Project tokens earned and not yet collected, human units. */
  tokenAccrued: number;
  /** WETH earned and not yet collected, human units. */
  wethAccrued: number;
  /** The share of each that WOULD reach the staking pool on distribution —
   *  the rest is burned (token side) or goes to the platform (WETH side). */
  tokenToStakingShare: number;
  wethToStakingShare: number;
  /** True once we have a real reading, so callers can tell "nothing accrued"
   *  from "haven't read it yet". */
  loaded: boolean;
}

export function usePoolAccruedFees(
  chain: ChainUiConfig,
  /** The UNISWAP NFT token id, not the FeeLocker position id.
   *
   *  These are different numbers — MSIMP is FeeLocker position 10 and NFT
   *  1124659 — and this argument was being given the position id, which
   *  collect() then treated as a tokenId. It reverts (or worse, addresses
   *  a stranger's position), the simulation fails, and the hook returns
   *  loaded:false forever. Silent, because a failed simulation is a
   *  legitimate state here and `retry: false` keeps it quiet: the staking
   *  APY simply fell back to distributed-only and looked plausible, and
   *  the creator-fee panel's uncollected row never appeared at all.
   *  launches.nft_token_id is the value to pass. */
  nftTokenId: string | number | undefined,
  projectTokenIsToken0: boolean | undefined,
  tokenDecimals: number
): PoolAccruedFees {
  // The split is configurable on FeeLocker, so it is read rather than assumed.
  const { data: tokenStakingBps } = useReadContract({
    address: chain.feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "tokenStakingBps",
    chainId: chain.chainId,
  });
  const { data: wethStakingBps } = useReadContract({
    address: chain.feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "wethStakingBps",
    chainId: chain.chainId,
  });

  // Simulated, never sent. `recipient` is irrelevant to the returned amounts
  // and is the zero address so this can never be mistaken for a real claim;
  // the caller is FeeLocker, which is the only address allowed to collect.
  const { data: sim } = useSimulateContract({
    address: chain.positionManagerAddress,
    abi: positionManagerAbi,
    functionName: "collect",
    args: nftTokenId !== undefined
      ? [
          {
            tokenId: BigInt(nftTokenId),
            recipient: zeroAddress,
            amount0Max: maxUint128,
            amount1Max: maxUint128,
          },
        ]
      : undefined,
    account: chain.feeLockerAddress,
    chainId: chain.chainId,
    query: {
      enabled: nftTokenId !== undefined && projectTokenIsToken0 !== undefined,
      // Fees accrue with every trade; a minute is fresh enough for a rate
      // measured over the pool's lifetime.
      staleTime: 60_000,
      refetchInterval: 60_000,
      // A revert here is not an error worth surfacing — it just means no
      // estimate from this source.
      retry: false,
    },
  });

  return useMemo(() => {
    const result = sim?.result as readonly [bigint, bigint] | undefined;
    if (!result || projectTokenIsToken0 === undefined) {
      return {
        tokenAccrued: 0,
        wethAccrued: 0,
        tokenToStakingShare: 0,
        wethToStakingShare: 0,
        loaded: false,
      };
    }

    // Same ordering logic FeeLocker uses: which side is the project token
    // depends on the pool's token0/token1 sort, not on anything we choose.
    const [amount0, amount1] = result;
    const tokenRaw = projectTokenIsToken0 ? amount0 : amount1;
    const wethRaw = projectTokenIsToken0 ? amount1 : amount0;

    const tokenAccrued = Number(formatUnits(tokenRaw, tokenDecimals));
    const wethAccrued = Number(formatEther(wethRaw));

    // Default to zero share rather than 100% if the bps read has not landed:
    // overstating what reaches stakers is the worse error.
    const tokenBps = Number(tokenStakingBps ?? 0);
    const wethBps = Number(wethStakingBps ?? 0);

    return {
      tokenAccrued,
      wethAccrued,
      tokenToStakingShare: (tokenAccrued * tokenBps) / 10000,
      wethToStakingShare: (wethAccrued * wethBps) / 10000,
      loaded: true,
    };
  }, [sim, projectTokenIsToken0, tokenDecimals, tokenStakingBps, wethStakingBps]);
}
