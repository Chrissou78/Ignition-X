import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { formatUnits } from "viem";
import { ChainUiConfig } from "@/config/chains";
import { erc20Abi, stakingPoolAbi } from "@/config/abis";

export interface TvlSource {
  token_address: string;
  // Null for an Ignition X V2 launch: its liquidity lives inside the V4 PoolManager, not in a pool contract,
  // so there is no pool balance to read and the pool figures stay null for it.
  pool_address: string | null;
  fee_locker_positions: { staking_pool_address: string | null } | null;
}

export interface TokenTvlInfo {
  /** WETH sitting in this token's pool, human units. The ETH side of the LP. */
  wethInPool: number | null;
  /** Project tokens sitting in the same pool, human units. */
  tokenInPool: number | null;
  /** Each side priced, so the split behind poolTvlUsd is visible rather than
   *  collapsed into one number. */
  wethSideUsd: number | null;
  tokenSideUsd: number | null;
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
  const poolIndexes = useMemo(() => items.map((s, i) => (s.pool_address ? i : -1)).filter((i) => i >= 0), [items]);
  const stakingIndexes = useMemo(
    () => items.map((s, i) => (s.fee_locker_positions?.staking_pool_address ? i : -1)).filter((i) => i >= 0),
    [items]
  );

  const { data: wethBalances } = useReadContracts({
    contracts: chain
      ? poolIndexes.map((i) => ({
          address: chain.wethAddress,
          abi: erc20Abi,
          functionName: "balanceOf" as const,
          args: [items[i].pool_address as `0x${string}`] as const,
          chainId: chain.chainId,
        }))
      : [],
    query: { enabled: !!chain && poolIndexes.length > 0, refetchInterval: 30000 },
  });

  const { data: tokenBalances } = useReadContracts({
    contracts: chain
      ? poolIndexes.map((i) => ({
          address: items[i].token_address as `0x${string}`,
          abi: erc20Abi,
          functionName: "balanceOf" as const,
          args: [items[i].pool_address as `0x${string}`] as const,
          chainId: chain.chainId,
        }))
      : [],
    query: { enabled: !!chain && poolIndexes.length > 0, refetchInterval: 30000 },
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
    // Totalled across launches. The WETH side sums as an AMOUNT because every
    // pool's ETH side is the same asset; the project-token side is only summed
    // in USD, because adding a count of MSIMP to a count of ToePix produces a
    // number that means nothing.
    let platformPoolWeth = 0;
    let platformPoolWethUsd = 0;
    let platformPoolTokenUsd = 0;
    let anyPoolKnown = false;
    let anyStakingKnown = false;

    items.forEach((s, i) => {
      const key = s.token_address.toLowerCase();
      const tokenUsdPrice = tokenUsdPriceByAddress.get(key);

      let poolTvlUsd: number | null = null;
      let wethInPool: number | null = null;
      let tokenInPool: number | null = null;
      let wethSideUsd: number | null = null;
      let tokenSideUsd: number | null = null;
      const poolIdx = poolIndexes.indexOf(i);
      const wethResult = poolIdx >= 0 ? wethBalances?.[poolIdx] : undefined;
      const tokenResult = poolIdx >= 0 ? tokenBalances?.[poolIdx] : undefined;
      // The AMOUNTS are recorded whenever the balance reads succeed, even if a
      // price is missing — a pool's composition is a fact about the pool, and
      // withholding it because Dexscreener has no quote for a young token is
      // the kind of thing that made the APY disappear on exactly the launches
      // people were asking about.
      if (wethResult?.status === "success") {
        wethInPool = Number(formatUnits(wethResult.result as bigint, 18));
        platformPoolWeth += wethInPool;
      }
      if (tokenResult?.status === "success") {
        tokenInPool = Number(formatUnits(tokenResult.result as bigint, 18));
      }
      if (wethInPool !== null && tokenInPool !== null && wethUsdPrice && tokenUsdPrice != null) {
        wethSideUsd = wethInPool * wethUsdPrice;
        tokenSideUsd = tokenInPool * tokenUsdPrice;
        poolTvlUsd = wethSideUsd + tokenSideUsd;
        platformPoolTvlUsd += poolTvlUsd;
        platformPoolWethUsd += wethSideUsd;
        platformPoolTokenUsd += tokenSideUsd;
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

      byAddress.set(key, { poolTvlUsd, stakingTvlUsd, wethInPool, tokenInPool, wethSideUsd, tokenSideUsd });
    });

    return {
      byAddress,
      platformPoolTvlUsd: anyPoolKnown ? platformPoolTvlUsd : null,
      platformStakingTvlUsd: anyStakingKnown ? platformStakingTvlUsd : null,
      /** Total WETH across every launch's pool, as an amount. Not gated on
       *  anyPoolKnown: it needs no price at all, so it can be shown while the
       *  USD figures are still resolving. */
      platformPoolWeth: wethBalances ? platformPoolWeth : null,
      platformPoolWethUsd: anyPoolKnown ? platformPoolWethUsd : null,
      platformPoolTokenUsd: anyPoolKnown ? platformPoolTokenUsd : null,
    };
  }, [items, wethBalances, tokenBalances, totalStakedResults, poolIndexes, stakingIndexes, wethUsdPrice, tokenUsdPriceByAddress]);
}
