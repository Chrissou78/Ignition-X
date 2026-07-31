import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { formatUnits } from "viem";
import { ChainUiConfig } from "@/config/chains";
import { erc20Abi, stakingPoolAbi } from "@/config/abis";

export interface TvlSource {
  token_address: string;
  pool_address: string;
  fee_locker_positions: { staking_pool_address: string | null } | null;
}

export interface TokenTvlInfo {
  // WETH-side + project-token-side of whatever's actually sitting in this
  // token's own pool right now — every launch seeds an initial LP position
  // there permanently, and anyone can add more via the Pool page, so the
  // pool's own live reserves already capture "all LP provided via the
  // platform" without needing to track individual deposits.
  poolTvlUsd: number | null;
  // stakingPool.totalStaked() already includes locked bonus conversions
  // alongside plain staked deposits (see StakingPanel) — the pool's own
  // number is the full "value locked in staking" figure, no separate
  // aggregation needed.
  stakingTvlUsd: number | null;
}

// Shared by the platform-wide analytics modal (many tokens at once, via
// wagmi's multicall batching) and a single token's own detail page (one
// entry) — same batched-read shape either way, just a longer or shorter
// input array.
export function useTvlStats(
  chain: ChainUiConfig | undefined,
  sources: TvlSource[] | undefined,
  wethUsdPrice: number | undefined,
  // Each token's own USD price (market-cap-derived, i.e. priceInWeth *
  // wethUsdPrice, or marketCapUsd / PROJECT_SUPPLY — whichever a caller
  // already has on hand) — decoupled from useTokenMarketCaps's own shape
  // so this hook doesn't force a second, redundant market-cap fetch.
  tokenUsdPriceByAddress: Map<string, number | null>
) {
  const items = sources ?? [];
  const stakingIndexes = useMemo(
    () => items.map((s, i) => (s.fee_locker_positions?.staking_pool_address ? i : -1)).filter((i) => i >= 0),
    [items]
  );

  const { data: wethBalances } = useReadContracts({
    contracts: chain
      ? items.map((s) => ({
          address: chain.wethAddress,
          abi: erc20Abi,
          functionName: "balanceOf" as const,
          args: [s.pool_address as `0x${string}`] as const,
          chainId: chain.chainId,
        }))
      : [],
    query: { enabled: !!chain && items.length > 0, refetchInterval: 30000 },
  });

  const { data: tokenBalances } = useReadContracts({
    contracts: chain
      ? items.map((s) => ({
          address: s.token_address as `0x${string}`,
          abi: erc20Abi,
          functionName: "balanceOf" as const,
          args: [s.pool_address as `0x${string}`] as const,
          chainId: chain.chainId,
        }))
      : [],
    query: { enabled: !!chain && items.length > 0, refetchInterval: 30000 },
  });

  const { data: totalStakedResults } = useReadContracts({
    contracts: chain
      ? stakingIndexes.map((i) => ({
          address: items[i].fee_locker_positions!.staking_pool_address as `0x${string}`,
          abi: stakingPoolAbi,
          functionName: "totalStaked" as const,
          chainId: chain.chainId,
        }))
      : [],
    query: { enabled: !!chain && stakingIndexes.length > 0, refetchInterval: 30000 },
  });

  return useMemo(() => {
    const byAddress = new Map<string, TokenTvlInfo>();
    let platformPoolTvlUsd = 0;
    let platformStakingTvlUsd = 0;
    let anyPoolKnown = false;
    let anyStakingKnown = false;

    items.forEach((s, i) => {
      const key = s.token_address.toLowerCase();
      const tokenUsdPrice = tokenUsdPriceByAddress.get(key);

      let poolTvlUsd: number | null = null;
      const wethResult = wethBalances?.[i];
      const tokenResult = tokenBalances?.[i];
      if (wethResult?.status === "success" && tokenResult?.status === "success" && wethUsdPrice && tokenUsdPrice != null) {
        const wethInPool = Number(formatUnits(wethResult.result as bigint, 18));
        const tokenInPool = Number(formatUnits(tokenResult.result as bigint, 18));
        poolTvlUsd = wethInPool * wethUsdPrice + tokenInPool * tokenUsdPrice;
        platformPoolTvlUsd += poolTvlUsd;
        anyPoolKnown = true;
      }

      let stakingTvlUsd: number | null = null;
      const stakingIdx = stakingIndexes.indexOf(i);
      if (stakingIdx >= 0) {
        const stakedResult = totalStakedResults?.[stakingIdx];
        if (stakedResult?.status === "success" && tokenUsdPrice != null) {
          const staked = Number(formatUnits(stakedResult.result as bigint, 18));
          stakingTvlUsd = staked * tokenUsdPrice;
          platformStakingTvlUsd += stakingTvlUsd;
          anyStakingKnown = true;
        }
      }

      byAddress.set(key, { poolTvlUsd, stakingTvlUsd });
    });

    return {
      byAddress,
      platformPoolTvlUsd: anyPoolKnown ? platformPoolTvlUsd : null,
      platformStakingTvlUsd: anyStakingKnown ? platformStakingTvlUsd : null,
    };
  }, [items, wethBalances, tokenBalances, totalStakedResults, stakingIndexes, wethUsdPrice, tokenUsdPriceByAddress]);
}
