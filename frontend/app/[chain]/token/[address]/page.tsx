"use client";

import { useMemo } from "react";
import { notFound, useParams } from "next/navigation";
import { useReadContract, useReadContracts } from "wagmi";
import { formatEther } from "viem";
import { getChainConfig } from "@/config/chains";
import { erc20Abi, launchTokenAbi } from "@/config/abis";
import { useToken } from "@/hooks/useToken";
import { usePoolPrice } from "@/hooks/usePoolPrice";
import { usePoolTokenOrder } from "@/hooks/usePoolTokenOrder";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useDexPaid } from "@/hooks/useDexPaid";
import { useTvlStats, TvlSource } from "@/hooks/useTvlStats";
import { tickToPrice } from "@/lib/uniswapMath";
import { PROJECT_SUPPLY, TICK_LOWER_BELOW, TICK_UPPER_ABOVE } from "@/lib/launchConstants";
import { TokenHeader } from "@/components/token/TokenHeader";
import { MarketCapBar } from "@/components/token/MarketCapBar";
import { BuySellPanel } from "@/components/token/BuySellPanel";
import { PriceChart } from "@/components/token/PriceChart";
import { TopHoldersMini } from "@/components/token/TopHoldersMini";
import { TokenTvlStats } from "@/components/token/TokenTvlStats";
import { ClaimFeesPanel } from "@/components/token/ClaimFeesPanel";
import { TokenTabs } from "@/components/token/TokenTabs";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Skeleton } from "@/components/ui/Skeleton";

// Mirrors the loaded page's shape (header, market cap bar, chart + side
// panels) so the layout doesn't jump once the token finishes loading.
function TokenDetailSkeleton() {
  return (
    <>
      <div className="mb-6 rounded-panel border border-line overflow-hidden p-6">
        <div className="flex items-center gap-4 flex-wrap mb-4">
          <Skeleton className="w-[70px] h-[70px] rounded-2xl shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-7 w-52" />
            <Skeleton className="h-4 w-40" />
          </div>
          <Skeleton className="h-8 w-32" />
        </div>
        <Skeleton className="h-4 w-2/3 max-w-2xl" />
      </div>
      <div className="mb-6 rounded-panel border border-line bg-grad-panel p-4 space-y-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-2.5 w-full rounded-full" />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-10">
        <div className="lg:col-span-2 space-y-4">
          <Skeleton className="h-80 w-full rounded-panel" />
          <Skeleton className="h-48 w-full rounded-panel" />
        </div>
        <div className="space-y-4">
          <Skeleton className="h-56 w-full rounded-panel" />
          <Skeleton className="h-32 w-full rounded-panel" />
          <Skeleton className="h-40 w-full rounded-panel" />
        </div>
      </div>
    </>
  );
}

export default function TokenDetailPage() {
  const params = useParams<{ chain: string; address: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const tokenAddress = params.address as `0x${string}`;
  const { data: token, isLoading, isError } = useToken(chainConfig, tokenAddress);

  const { projectTokenIsToken0 } = usePoolTokenOrder(tokenAddress, chainConfig.wethAddress);

  const { price } = usePoolPrice(
    token?.pool_address as `0x${string}` | undefined,
    projectTokenIsToken0,
    chainConfig.chainId
  );

  const { dexPaid } = useDexPaid(chainConfig, tokenAddress, token?.launch_metadata?.dex_paid);

  const { data: prices } = useTokenPrices([
    { address: chainConfig.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const wethUsdPrice = prices?.[chainConfig.wethAddress.toLowerCase()];
  const marketCapUsd = price && wethUsdPrice ? price * PROJECT_SUPPLY * wethUsdPrice : null;
  const priceUsd = price != null && wethUsdPrice ? price * wethUsdPrice : null;

  const tvlSources = useMemo<TvlSource[]>(
    () =>
      token
        ? [
            {
              token_address: token.token_address,
              pool_address: token.pool_address,
              fee_locker_positions: token.fee_locker_positions
                ? { staking_pool_address: token.fee_locker_positions.staking_pool_address }
                : null,
            },
          ]
        : [],
    [token]
  );
  const tokenUsdPriceByAddress = useMemo(() => {
    const map = new Map<string, number | null>();
    if (token) map.set(token.token_address.toLowerCase(), marketCapUsd != null ? marketCapUsd / PROJECT_SUPPLY : null);
    return map;
  }, [token, marketCapUsd]);
  const { byAddress: tvlByAddress } = useTvlStats(chainConfig, tvlSources, wethUsdPrice, tokenUsdPriceByAddress);
  const tokenTvl = token ? tvlByAddress.get(token.token_address.toLowerCase()) : undefined;

  // Derived from the same swap history PriceChart plots — not a separate
  // fetch. Falls back to the seeded launch price when the token is younger
  // than 24h (there's no "24h ago" trade to compare against yet).
  const change24h = useMemo(() => {
    if (!token || price === null) return null;
    const cutoffMs = Date.now() - 24 * 3600 * 1000;
    const launchMs = new Date(token.timestamp).getTime();
    const priorSwaps = token.swaps.filter((s) => new Date(s.timestamp).getTime() <= cutoffMs);

    let oldPrice: number;
    if (priorSwaps.length > 0) {
      oldPrice = tickToPrice(priorSwaps[priorSwaps.length - 1].tick, projectTokenIsToken0);
    } else if (launchMs <= cutoffMs) {
      return null; // launched >24h ago but no recorded trade before the cutoff — no honest baseline
    } else {
      oldPrice = tickToPrice(projectTokenIsToken0 ? TICK_LOWER_BELOW : TICK_UPPER_ABOVE, projectTokenIsToken0);
    }
    if (!oldPrice) return null;
    return ((price - oldPrice) / oldPrice) * 100;
  }, [token, price, projectTokenIsToken0]);

  const { data: wethInPool } = useReadContract({
    address: chainConfig.wethAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: token?.pool_address ? [token.pool_address as `0x${string}`] : undefined,
    chainId: chainConfig.chainId,
    query: { enabled: !!token?.pool_address, refetchInterval: 6000 },
  });
  const ethCollected = wethInPool ? Number(formatEther(wethInPool as bigint)) : null;

  // Both reads only need `tokenAddress` (from the URL, available
  // immediately) — batched into one multicall instead of two separate RPC
  // round trips, since neither has to wait on the other or on `token`.
  //
  // ERC20Burnable decrements totalSupply() on every burn, so that's already
  // "supply minus burnt" straight from the token itself — no need to also
  // read FeeLocker's burn stats and subtract. On-chain metadata is the
  // source of truth for logo/description/socials — set once in the
  // LaunchToken constructor, can never drift or be silently lost the way a
  // failed Supabase write could. Banner still comes from Supabase since it
  // isn't part of the on-chain TokenInfo struct.
  const { data: tokenReads, isLoading: infoLoading } = useReadContracts({
    contracts: [
      { address: tokenAddress, abi: erc20Abi, functionName: "totalSupply", chainId: chainConfig.chainId },
      { address: tokenAddress, abi: launchTokenAbi, functionName: "getTokenInfo", chainId: chainConfig.chainId },
    ] as const,
    query: { enabled: Boolean(tokenAddress) },
  });
  const circulatingSupply = tokenReads?.[0]?.result;
  const onChainInfo = tokenReads?.[1]?.result;

  const mergedMetadata = onChainInfo
    ? {
        description: onChainInfo.description,
        logo_url: onChainInfo.logo,
        website_url: onChainInfo.socials.website,
        twitter_url: onChainInfo.socials.twitter,
        telegram_url: onChainInfo.socials.telegram,
        discord_url: onChainInfo.socials.discord,
        farcaster_url: onChainInfo.socials.farcaster,
        banner_url: token?.launch_metadata?.banner_url ?? null,
        // Off-chain only (no on-chain equivalent), so it always comes from
        // Supabase even when the on-chain read wins for everything else.
        extra_socials: token?.launch_metadata?.extra_socials ?? [],
      }
    : (token?.launch_metadata ?? null);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-6xl mx-auto px-4 pt-32 pb-16">
        {isLoading && <TokenDetailSkeleton />}
        {isError && <p role="alert" className="text-red-400">Couldn't load this token.</p>}

        {token && (
          <>
            <TokenHeader
              name={token.name}
              symbol={token.symbol}
              tokenAddress={token.token_address}
              chainId={chainConfig.chainId}
              chainName={chainConfig.name}
              timestamp={token.timestamp}
              price={price}
              priceUsd={priceUsd}
              change24h={change24h}
              circulatingSupply={circulatingSupply as bigint | undefined}
              metadata={mergedMetadata}
              metadataLoading={infoLoading}
              dexPaid={dexPaid}
            />
            <MarketCapBar
              marketCapUsd={marketCapUsd}
              ethCollected={ethCollected}
              symbol={token.symbol}
            />

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-10">
              <div className="lg:col-span-2">
                <PriceChart
                  swaps={token.swaps}
                  projectTokenIsToken0={projectTokenIsToken0}
                  wethUsdPrice={wethUsdPrice}
                  launchTimestamp={token.timestamp}
                />
                {/* Trades/Holders/Chat/Burns sit directly under the chart,
                    in the same column — mirrors the mockup's layout instead
                    of running full-width below the whole grid. */}
                <div className="mt-4">
                  <TokenTabs
                    chain={chainConfig}
                    launchId={token.id}
                    tokenAddress={tokenAddress}
                    symbol={token.symbol}
                    projectTokenIsToken0={projectTokenIsToken0}
                  />
                </div>
              </div>
              <div>
                {/* Buy / Sell / Burn — spontaneous burning is available to
                    any holder, not just the creator. */}
                <BuySellPanel chain={chainConfig} tokenAddress={tokenAddress} price={price} wethUsdPrice={wethUsdPrice} />
                <TokenTvlStats
                  stakingTvlUsd={tokenTvl?.stakingTvlUsd ?? null}
                  poolTvlUsd={tokenTvl?.poolTvlUsd ?? null}
                />
                <TopHoldersMini launchId={token.id} projectTokenIsToken0={projectTokenIsToken0} />
                {/* Fee claiming is permissionless under the current
                    FeeLocker.sol — anyone can trigger collectAndDistribute,
                    which routes fees to staking/burn per protocol-level
                    parameters. No creator gating needed here anymore. */}
                <ClaimFeesPanel
                  chain={chainConfig}
                  positionId={token.position_id ? BigInt(token.position_id) : undefined}
                  tokenAddress={tokenAddress}
                  symbol={token.symbol}
                  projectTokenIsToken0={projectTokenIsToken0}
                />
              </div>
            </div>
          </>
        )}
      </main>
    </PageChrome>
  );
}
