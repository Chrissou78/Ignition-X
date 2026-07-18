"use client";

import { notFound, useParams } from "next/navigation";
import { useAccount, useReadContract } from "wagmi";
import { formatEther } from "viem";
import { getChainConfig } from "@/config/chains";
import { erc20Abi, launchTokenAbi } from "@/config/abis";
import { useToken } from "@/hooks/useToken";
import { usePoolPrice } from "@/hooks/usePoolPrice";
import { usePoolTokenOrder } from "@/hooks/usePoolTokenOrder";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { TokenHeader } from "@/components/token/TokenHeader";
import { MarketCapBar } from "@/components/token/MarketCapBar";
import { BuySellPanel } from "@/components/token/BuySellPanel";
import { PriceChart } from "@/components/token/PriceChart";
import { TopHoldersMini } from "@/components/token/TopHoldersMini";
import { ClaimFeesPanel } from "@/components/token/ClaimFeesPanel";
import { TokenTabs } from "@/components/token/TokenTabs";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";

export default function TokenDetailPage() {
  const params = useParams<{ chain: string; address: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const tokenAddress = params.address as `0x${string}`;
  const { data: token, isLoading, isError } = useToken(chainConfig, tokenAddress);
  const { address } = useAccount();

  const { projectTokenIsToken0 } = usePoolTokenOrder(
    token?.pool_address as `0x${string}` | undefined,
    tokenAddress
  );

  const { price, tick } = usePoolPrice(
    token?.pool_address as `0x${string}` | undefined,
    projectTokenIsToken0 ?? true
  );

  const { data: prices } = useTokenPrices([
    { address: chainConfig.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const wethUsdPrice = prices?.[chainConfig.wethAddress.toLowerCase()];
  const marketCapUsd = price && wethUsdPrice ? price * PROJECT_SUPPLY * wethUsdPrice : null;

  const { data: wethInPool } = useReadContract({
    address: chainConfig.wethAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: token?.pool_address ? [token.pool_address as `0x${string}`] : undefined,
    query: { enabled: !!token?.pool_address },
  });
  const ethCollected = wethInPool ? Number(formatEther(wethInPool as bigint)) : null;

  // On-chain metadata is the source of truth for logo/description/socials —
  // it's set once in the LaunchToken constructor and can never drift or be
  // silently lost the way a failed Supabase write could. Banner still comes
  // from Supabase since it isn't part of the on-chain TokenInfo struct.
  const { data: onChainInfo, isLoading: infoLoading } = useReadContract({
    address: tokenAddress,
    abi: launchTokenAbi,
    functionName: "getTokenInfo",
    query: { enabled: Boolean(tokenAddress) },
  });

  const mergedMetadata = onChainInfo
    ? {
        description: onChainInfo.description,
        logo_url: onChainInfo.logo,
        website_url: onChainInfo.socials.website,
        twitter_url: onChainInfo.socials.twitter,
        telegram_url: onChainInfo.socials.telegram,
        discord_url: onChainInfo.socials.discord,
        farcaster_url: onChainInfo.socials.farcaster,
        // banner isn't on-chain — fall back to the cached Supabase value
        banner_url: token?.launch_metadata?.banner_url ?? null,
      }
    : token?.launch_metadata; // older/pre-v4 tokens with no on-chain info yet

  const ready = token && projectTokenIsToken0 !== null;
  const isCreator = !!address && !!token && address.toLowerCase() === token.creator.toLowerCase();

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-6xl mx-auto px-4 pt-32 pb-16">
        {isLoading && <p className="text-muted">Loading token…</p>}
        {isError && <p role="alert" className="text-red-400">Couldn't load this token.</p>}

        {ready && (
          <>
            <TokenHeader
              name={token.name}
              symbol={token.symbol}
              tokenAddress={token.token_address}
              chainName={chainConfig.name}
              price={price}
              metadata={mergedMetadata}
              metadataLoading={infoLoading}
            />
            <MarketCapBar
              marketCapUsd={marketCapUsd}
              tick={tick}
              projectTokenIsToken0={projectTokenIsToken0!}
              ethCollected={ethCollected}
            />

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-10">
              <div className="lg:col-span-2">
                <PriceChart
                  swaps={token.swaps}
                  projectTokenIsToken0={projectTokenIsToken0!}
                  wethUsdPrice={wethUsdPrice}
                  launchTimestamp={token.timestamp}
                />
              </div>
              <div>
                {/* Buy / Sell / Burn — spontaneous burning now lives here,
                    available to any holder, not just the creator. */}
                <BuySellPanel chain={chainConfig} tokenAddress={tokenAddress} price={price} wethUsdPrice={wethUsdPrice} />
                <TopHoldersMini launchId={token.id} projectTokenIsToken0={projectTokenIsToken0!} />
                {/* Creator-only: claim accrued fees. The auto-burn-on-claim
                    allocation (creatorBurnBps) and its statistics belong to
                    this panel's settings UI — pending a follow-up update
                    to ClaimFeesPanel.tsx to surface getPositionStats(). */}
                <ClaimFeesPanel
                  chain={chainConfig}
                  positionId={token.position_id ? BigInt(token.position_id) : undefined}
                  symbol={token.symbol}
                  projectTokenIsToken0={projectTokenIsToken0}
                  isCreator={isCreator}
                />
              </div>
            </div>

            <TokenTabs
              chain={chainConfig}
              launchId={token.id}
              tokenAddress={tokenAddress}
              symbol={token.symbol}
              projectTokenIsToken0={projectTokenIsToken0!}
            />
          </>
        )}
      </main>
    </PageChrome>
  );
}
