"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import type { ChainUiConfig } from "@/config/chains";
import type { TokenDetailRow } from "@/lib/api";
import { erc20Abi, launchTokenAbi } from "@/config/abis";
import { getV2Chain } from "@/config/v2";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useDexPaid } from "@/hooks/useDexPaid";
import { useMoontok } from "@/hooks/useMoontok";
import { useCandles } from "@/hooks/useCandles";
import { useV2MarketCap } from "@/hooks/v2/useV2MarketCap";
import { bondingPercent, TOTAL_SUPPLY } from "@/lib/v2/math";
import { graduationMarketCapEth, startMarketCapEth, v2GraduationProgress } from "@/lib/v2/tokenPage";
import { graduationThreshold } from "@/lib/launchConstants";
import { TokenHeader } from "@/components/token/TokenHeader";
import { MarketCapBar } from "@/components/token/MarketCapBar";
import { PriceChart } from "@/components/token/PriceChart";
import { ChartStatsRow } from "@/components/token/ChartStatsRow";
import { TopHoldersMini } from "@/components/token/TopHoldersMini";
import { EditMetadataPanel } from "@/components/token/EditMetadataPanel";
import { TokenTabs } from "@/components/token/TokenTabs";
import { V2BuySellPanel } from "@/components/v2/V2BuySellPanel";
import { V2SafetyPanel } from "@/components/v2/V2SafetyPanel";
import { V2RewardPanels } from "@/components/v2/V2RewardPanels";
import { V2WhitelistHoldings } from "@/components/v2/V2WhitelistHoldings";
import { useV2Safety } from "@/hooks/v2/useV2Safety";
import { launchFeeMode } from "@/lib/feeModePill";

// The body of an Ignition X V2 launch's token page. The page renders it instead of the V1 body whenever the
// row is version 2, so no V1-only hook (pool contract reads, the position NFT, FeeLocker) ever sees a V2 row;
// it reuses every V1 component that has no V1-only assumption (header, chart, trades, holders, chat, burns).
// Price comes from the V4 pool through StateView, progress to graduation is the indexer's ETH value collected
// in the pool over the 4.2 ETH threshold (with the pool tick's position in the launch range as a labelled
// secondary figure), and trading goes through the Universal Router. Staking, the creator-vault claim and the Distribute button are
// V2RewardPanels, which decides from the row's own fee destinations which of them to show.
//
// A row whose id is not a database id (the dev preview's synthetic launch) reads nothing from the database:
// candles, trades, holders and the safety data all key off `launchId`, which is undefined for it.
export function V2TokenView({
  row,
  chain,
  onMetadataSaved,
  indexing = false,
}: {
  row: TokenDetailRow;
  chain: ChainUiConfig;
  onMetadataSaved?: () => void;
  // A launch rebuilt from its receipt that the indexer has not written yet (lib/v2/justLaunched.ts): trading and
  // the on-chain figures work, and an "indexing" note stands where the chart, trades and holders will appear.
  indexing?: boolean;
}) {
  const v2 = getV2Chain(chain.chainId);
  const tokenAddress = row.token_address as `0x${string}`;
  const launchId = row.id > 0 ? row.id : undefined;
  const nativeLabel = chain.nativeCurrencyLabel;
  const pairSymbol = row.pair_symbol ?? nativeLabel;
  const pairDecimals = row.pair_decimals ?? 18;
  const tokenIsCurrency0 = !!row.token_is_currency0;

  const market = useV2MarketCap(row, chain.chainId);
  const { dexPaid, url: dexUrl } = useDexPaid(chain, tokenAddress, row.launch_metadata?.dex_paid);
  const moontok = useMoontok(chain, tokenAddress);

  const { data: prices } = useTokenPrices([
    { address: chain.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const wethUsdPrice = prices?.[chain.wethAddress.toLowerCase()];
  const marketCapUsd = market.marketCapEth !== null && wethUsdPrice ? market.marketCapEth * wethUsdPrice : null;
  const priceUsd = market.priceEth !== null && wethUsdPrice ? market.priceEth * wethUsdPrice : null;

  // The bar is graduation progress, the figure PROBETS settles on (see v2GraduationProgress). The pool tick's
  // position in the whole launch range is shown under it, labelled, as it is a different and slower measure.
  const graduation = v2GraduationProgress(row, graduationThreshold(chain.slug));
  const graduationMcap = v2 ? graduationMarketCapEth(row, graduation.thresholdEth, v2.weth) : null;
  const rangePercent =
    market.tick !== undefined && row.range_tick_lower != null && row.range_tick_upper != null
      ? bondingPercent(market.tick, row.range_tick_lower, row.range_tick_upper, tokenIsCurrency0)
      : null;

  // Same candle-based stats as a V1 token: candles hold the ETH market cap for both versions. The baseline for a
  // launch younger than a day with no older candle is its start market cap, as V1 uses its seeded price.
  const { data: hourlyCandles } = useCandles(chain, launchId, "1h");
  const seedMcap = v2 ? startMarketCapEth(row, v2.weth) : null;
  const change24h = useMemo(() => {
    if (!hourlyCandles || market.marketCapEth === null) return null;
    const launchMs = new Date(row.timestamp).getTime();
    const cutoffMs = Date.now() - 24 * 3600_000;
    if (hourlyCandles.length === 0) {
      if (launchMs > cutoffMs && seedMcap) return ((market.marketCapEth - seedMcap) / seedMcap) * 100;
      return null;
    }
    const latest = hourlyCandles[hourlyCandles.length - 1];
    const old = [...hourlyCandles].reverse().find((c) => c.bucketStart <= cutoffMs);
    if (old) return old.close ? ((latest.close - old.close) / old.close) * 100 : null;
    if (launchMs <= cutoffMs || !seedMcap) return null;
    return ((latest.close - seedMcap) / seedMcap) * 100;
  }, [hourlyCandles, market.marketCapEth, row.timestamp, seedMcap]);
  const change1h = useMemo(() => {
    if (!hourlyCandles || hourlyCandles.length < 2) return null;
    const latest = hourlyCandles[hourlyCandles.length - 1];
    const prev = hourlyCandles[hourlyCandles.length - 2];
    return prev.close ? ((latest.close - prev.close) / prev.close) * 100 : null;
  }, [hourlyCandles]);
  const volume24hUsd = useMemo(() => {
    if (!hourlyCandles || !wethUsdPrice) return null;
    const cutoffMs = Date.now() - 24 * 3600_000;
    return hourlyCandles.filter((c) => c.bucketStart >= cutoffMs).reduce((sum, c) => sum + c.volumeWeth, 0) * wethUsdPrice;
  }, [hourlyCandles, wethUsdPrice]);

  // The V2 LaunchToken carries the same on-chain TokenInfo as V1's, so metadata is read the same way: on-chain
  // first, launch_metadata after a community takeover (see the V1 page for why).
  const { data: tokenReads, isLoading: infoLoading } = useReadContracts({
    contracts: [
      { address: tokenAddress, abi: erc20Abi, functionName: "totalSupply", chainId: chain.chainId },
      { address: tokenAddress, abi: launchTokenAbi, functionName: "getTokenInfo", chainId: chain.chainId },
    ] as const,
    query: { enabled: Boolean(tokenAddress) },
  });
  const circulatingSupply = tokenReads?.[0]?.result;
  const onChainInfo = tokenReads?.[1]?.result;
  const lm = row.launch_metadata ?? null;
  const mergedMetadata = row.cto_at
    ? {
        description: lm?.description ?? null,
        logo_url: lm?.logo_url ?? onChainInfo?.logo ?? null,
        website_url: lm?.website_url ?? null,
        twitter_url: lm?.twitter_url ?? null,
        telegram_url: lm?.telegram_url ?? null,
        discord_url: lm?.discord_url ?? null,
        farcaster_url: null,
        banner_url: lm?.banner_url ?? null,
        extra_socials: lm?.extra_socials ?? [],
      }
    : onChainInfo
      ? {
          description: onChainInfo.description,
          logo_url: onChainInfo.logo,
          website_url: onChainInfo.socials.website,
          twitter_url: onChainInfo.socials.twitter,
          telegram_url: onChainInfo.socials.telegram,
          discord_url: onChainInfo.socials.discord,
          farcaster_url: onChainInfo.socials.farcaster,
          banner_url: lm?.banner_url ?? null,
          extra_socials: lm?.extra_socials ?? [],
        }
      : lm;
  // The whitelist (shared react-query cache with the safety panel and the whitelist card): its size for the header.
  const { data: safetyData } = useV2Safety(chain, row);

  return (
    <>
      <TokenHeader
        name={row.name}
        symbol={row.symbol}
        tokenAddress={row.token_address}
        chainId={chain.chainId}
        chainName={chain.name}
        timestamp={row.timestamp}
        price={market.priceEth}
        priceUsd={priceUsd}
        change24h={change24h}
        circulatingSupply={circulatingSupply as bigint | undefined}
        metadata={mergedMetadata}
        metadataLoading={infoLoading}
        dexPaid={dexPaid}
        feeMode={launchFeeMode(row)}
        ctoAt={row.cto_at ?? null}
        ctoReason={row.cto_reason ?? null}
        dexUrl={dexUrl}
        moontok={moontok}
        v2={{
          pairSymbol,
          pricePair: market.pricePair,
          ethSourceLabel: pairSymbol !== nativeLabel ? marketCapSourceLabel(market.source, pairSymbol) : null,
          creatorTaxBps: row.creator_tax_bps ?? 0,
          whitelistCount: safetyData?.whitelist.length ?? 0,
        }}
      />
      {row.cto_at ? (
        <>
          <p className="mb-3 -mt-4 text-xs text-muted">
            Community takeover on {new Date(row.cto_at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })} — this
            project&rsquo;s info is managed by Ignition X for its community.
          </p>
          <div className="mb-6">
            <EditMetadataPanel chain={chain} tokenAddress={tokenAddress} deployer={undefined} existing={lm} onSaved={onMetadataSaved} />
          </div>
        </>
      ) : (
        onChainInfo && (
          <div className="mb-6 -mt-4">
            <EditMetadataPanel
              chain={chain}
              tokenAddress={tokenAddress}
              deployer={onChainInfo.deployer as `0x${string}`}
              existing={lm}
              onSaved={onMetadataSaved}
            />
          </div>
        )
      )}
      <MarketCapBar
        marketCapUsd={marketCapUsd}
        ethCollected={null}
        symbol={row.symbol}
        graduated={graduation.graduated}
        percent={graduation.percent}
        venue="v4"
        poolValueEth={graduation.ethValue}
        graduationEth={graduation.thresholdEth}
        nativeLabel={chain.nativeCurrencyLabel}
        rangePercent={rangePercent}
      />
      {market.marketCapEth !== null && (
        <p className="-mt-4 mb-6 text-[11px] text-muted text-right font-mono" title={marketCapSourceNote(market.source, pairSymbol, nativeLabel)}>
          {market.marketCapEth.toLocaleString("en-US", { maximumFractionDigits: 3 })} {nativeLabel} market cap
          {/* For a non-ETH pair the two figures can come from different moments (the ETH value from the last indexed
              trade, the pair value from the live pool), so each says where it is from, inline. */}
          {pairSymbol !== nativeLabel && <> ({marketCapSourceLabel(market.source, pairSymbol)})</>}
          {pairSymbol !== nativeLabel && market.pricePair !== null && (
            <> · {(market.pricePair * TOTAL_SUPPLY).toLocaleString("en-US", { maximumFractionDigits: pairDecimals <= 6 ? 0 : 4 })} {pairSymbol} (live pool)</>
          )}
        </p>
      )}

      <V2WhitelistHoldings row={row} chain={chain} />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-10">
        <div className="lg:col-span-2">
          <ChartStatsRow marketCapUsd={marketCapUsd} change1h={change1h} change24h={change24h} volume24hUsd={volume24hUsd} />
          {indexing ? (
            <div role="status" className="rounded-panel border border-line bg-grad-panel p-6 text-sm text-muted">
              Indexing… Your token is live and can be traded now. Its chart, trades and holders appear here within a
              minute or two, and this page switches over by itself.
            </div>
          ) : launchId !== undefined ? (
            <PriceChart chain={chain} launchId={launchId} wethUsdPrice={wethUsdPrice} graduated={row.graduated} graduationMcapEth={graduationMcap} />
          ) : (
            <div className="rounded-panel border border-line bg-grad-panel p-6 text-sm text-muted">No chart for this launch yet.</div>
          )}
          {!indexing && (
            <div className="mt-4">
              <TokenTabs
                chain={chain}
                launchId={launchId}
                tokenAddress={tokenAddress}
                symbol={row.symbol}
                projectTokenIsToken0={tokenIsCurrency0}
                wethUsdPrice={wethUsdPrice}
                v2={{ pairSymbol, pairDecimals, tokenIsCurrency0 }}
              />
            </div>
          )}
        </div>
        <div>
          <V2BuySellPanel row={row} chain={chain} />
          <V2RewardPanels row={row} chain={chain} />
          <V2SafetyPanel row={row} chain={chain} />
          {!indexing && <TopHoldersMini launchId={launchId} projectTokenIsToken0={tokenIsCurrency0} tokenAddress={tokenAddress} chainId={chain.chainId} />}
        </div>
      </div>
    </>
  );
}

/** The short inline name of where an ETH figure comes from (see resolveMarketCapEth). */
function marketCapSourceLabel(source: string | null, pairSymbol: string): string {
  switch (source) {
    case "pool":
      return "live pool";
    case "candle":
      return "last indexed trade";
    case "reference-pool":
      return `live pool, ${pairSymbol} priced by its reference pool`;
    default:
      return "";
  }
}

function marketCapSourceNote(source: string | null, pairSymbol: string, nativeLabel: string): string {
  switch (source) {
    case "pool":
      return "From the live Uniswap V4 pool price.";
    case "candle":
      return `From the latest indexed trade: the pool price in ${pairSymbol}, valued in ${nativeLabel} at that trade's block.`;
    case "reference-pool":
      return `From the live pool price in ${pairSymbol}, valued in ${nativeLabel} with ${pairSymbol}'s reference Uniswap V3 pool.`;
    default:
      return "";
  }
}
