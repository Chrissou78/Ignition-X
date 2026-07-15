"use client";

import { notFound, useParams } from "next/navigation";
import { getChainConfig } from "@/config/chains";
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
import { TokenTabs } from "@/components/token/TokenTabs";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";

export default function TokenDetailPage() {
  const params = useParams<{ chain: string; address: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const tokenAddress = params.address as `0x${string}`;
  const { data: token, isLoading, isError } = useToken(chainConfig, tokenAddress);

  const { projectTokenIsToken0 } = usePoolTokenOrder(
    token?.pool_address as `0x${string}` | undefined,
    tokenAddress
  );

  const { price, tick } = usePoolPrice(
    token?.pool_address as `0x${string}` | undefined,
    projectTokenIsToken0 ?? true // safe default while token0() is still loading
  );

  const { data: prices } = useTokenPrices([
    { address: chainConfig.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const wethUsdPrice = prices?.[chainConfig.wethAddress.toLowerCase()];
  const marketCapUsd = price && wethUsdPrice ? price * PROJECT_SUPPLY * wethUsdPrice : null;

  const ready = token && projectTokenIsToken0 !== null;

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
              metadata={token.launch_metadata}
            />
            <MarketCapBar marketCapUsd={marketCapUsd} tick={tick} projectTokenIsToken0={projectTokenIsToken0!} />

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-10">
              <div className="lg:col-span-2">
                <PriceChart swaps={token.swaps} projectTokenIsToken0={projectTokenIsToken0!} />
              </div>
              <div>
                <BuySellPanel chain={chainConfig} tokenAddress={tokenAddress} price={price} wethUsdPrice={wethUsdPrice} />
                <TopHoldersMini chain={chainConfig} tokenAddress={tokenAddress} />
              </div>
            </div>

            <TokenTabs
              chain={chainConfig}
              tokenAddress={tokenAddress}
              swaps={token.swaps}
              projectTokenIsToken0={projectTokenIsToken0!}
            />
          </>
        )}
      </main>
    </PageChrome>
  );
}
