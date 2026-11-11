"use client";

import { useEffect, useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useReadContract, useReadContracts } from "wagmi";
import { formatEther } from "viem";
import { ArrowLeft } from "lucide-react";
import { getChainConfig } from "@/config/chains";
import { useSubdomain } from "@/lib/subdomain-context";
import { homeHref } from "@/lib/routes";
import { erc20Abi, launchTokenAbi } from "@/config/abis";
import { useToken } from "@/hooks/useToken";
import { useEnsureLaunchMetadata } from "@/hooks/useEnsureLaunchMetadata";
import { usePoolPrice } from "@/hooks/usePoolPrice";
import { usePoolTokenOrder } from "@/hooks/usePoolTokenOrder";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useDexPaid } from "@/hooks/useDexPaid";
import { useMoontok } from "@/hooks/useMoontok";
import { useTvlStats, TvlSource } from "@/hooks/useTvlStats";
import { useCandles } from "@/hooks/useCandles";
import { PROJECT_SUPPLY, initialMarketCapWeth } from "@/lib/launchConstants";
import { TokenHeader } from "@/components/token/TokenHeader";
import { MarketCapBar } from "@/components/token/MarketCapBar";
import { BuySellPanel } from "@/components/token/BuySellPanel";
import { PriceChart } from "@/components/token/PriceChart";
import { ChartStatsRow } from "@/components/token/ChartStatsRow";
import { TopHoldersMini } from "@/components/token/TopHoldersMini";
import { TokenTvlStats } from "@/components/token/TokenTvlStats";
import { ClaimFeesPanel } from "@/components/token/ClaimFeesPanel";
import { CreatorFeePanel, useCreatorFeeVault } from "@/components/stake/CreatorFeePanel";
import { LegacyVaultNote } from "@/components/stake/LegacyVaultNote";
import { chooseRewardPanel, useLiveRewardTarget } from "@/hooks/useLiveRewardTarget";
import { EditMetadataPanel } from "@/components/token/EditMetadataPanel";
import { TokenTabs } from "@/components/token/TokenTabs";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Skeleton } from "@/components/ui/Skeleton";
import { getV2Chain } from "@/config/v2";
import { V2TokenView } from "@/components/v2/V2TokenView";
import { JustLaunchedV2 } from "@/components/v2/JustLaunchedV2";
import { launchedTxFromSearch } from "@/lib/v2/justLaunched";
import type { TokenDetailRow } from "@/lib/api";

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

// One route, two launchpads. A V2 row (Ignition X on Uniswap V4) has no pool contract, no position NFT and no
// FeeLocker entry, and every one of the V1 body's reads assumes them, so the row's version picks which body
// renders: separate components rather than conditional hooks, so each keeps a fixed hook order and no V1 hook is
// ever handed a V2 row. Both bodies read the same cached token query. While it loads, and for every V1 row, the
// V1 body renders exactly as before.
export default function TokenDetailPage() {
  const params = useParams<{ chain: string; address: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();
  // Set when the launched pop-up sent the creator here (?launched=<tx hash>): until the indexer has the launch,
  // the page is rebuilt from that receipt and the token query is polled so the full view takes over by itself.
  // Read from window.location once mounted rather than useSearchParams, which needs a Suspense boundary.
  const [launchedTx, setLaunchedTx] = useState<`0x${string}` | null>(null);
  useEffect(() => setLaunchedTx(launchedTxFromSearch(window.location.search)), []);
  const { data: token, refetch } = useToken(chainConfig, params.address, { pollWhileMissing: launchedTx !== null });
  if (token?.version === 2) return <V2TokenDetailPage chainConfig={chainConfig} token={token} onSaved={() => refetch()} launchedTx={launchedTx} />;
  if (token === null && launchedTx && getV2Chain(chainConfig.chainId)) {
    return <JustLaunchedV2Page chainConfig={chainConfig} tokenAddress={params.address} txHash={launchedTx} />;
  }
  return <V1TokenDetailPage />;
}

// A V2 launch the indexer has not written yet, for the creator who just launched it (see JustLaunchedV2).
function JustLaunchedV2Page({
  chainConfig,
  tokenAddress,
  txHash,
}: {
  chainConfig: NonNullable<ReturnType<typeof getChainConfig>>;
  tokenAddress: string;
  txHash: `0x${string}`;
}) {
  const subdomain = useSubdomain();
  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-6xl mx-auto px-4 pt-32 pb-16">
        <a
          href={homeHref(chainConfig.slug, subdomain)}
          className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-chrome transition-colors mb-4"
        >
          <ArrowLeft size={15} /> Back
        </a>
        <JustLaunchedV2 chain={chainConfig} tokenAddress={tokenAddress} txHash={txHash} />
      </main>
    </PageChrome>
  );
}

function V2TokenDetailPage({
  chainConfig,
  token,
  onSaved,
  launchedTx,
}: {
  chainConfig: NonNullable<ReturnType<typeof getChainConfig>>;
  token: TokenDetailRow;
  onSaved: () => void;
  /** The launch transaction, when the launched pop-up sent the creator here: it carries the banner and extra links. */
  launchedTx: `0x${string}` | null;
}) {
  const subdomain = useSubdomain();
  // The creator may have left the launched pop-up before the metadata sync finished: do it here, then re-read the row.
  // With the launch transaction known, the sync also attaches the banner and extra links it carries.
  useEnsureLaunchMetadata(chainConfig.chainId, token.token_address, Boolean(token.launch_metadata) || Boolean(token.cto_at), onSaved, launchedTx);
  // With V2 switched off the site behaves as it did before V2 existed, when such a row was not in the database
  // at all: nothing about the token is shown, only that this site does not trade it.
  const enabled = !!getV2Chain(chainConfig.chainId);
  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-6xl mx-auto px-4 pt-32 pb-16">
        <a
          href={homeHref(chainConfig.slug, subdomain)}
          className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-chrome transition-colors mb-4"
        >
          <ArrowLeft size={15} /> Back
        </a>
        {enabled ? (
          <V2TokenView row={token} chain={chainConfig} onMetadataSaved={onSaved} />
        ) : (
          <p role="alert" className="text-muted">This token is not available on this site.</p>
        )}
      </main>
    </PageChrome>
  );
}

function V1TokenDetailPage() {
  const params = useParams<{ chain: string; address: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const tokenAddress = params.address as `0x${string}`;
  const subdomain = useSubdomain();
  const { data: token, isLoading, isError, refetch: refetchToken } = useToken(chainConfig, tokenAddress);
  // The creator may have left the launched pop-up before the metadata sync finished: do it here, then re-read the row.
  // True while the launch itself has not loaded (or does not exist), as the sync needs a launch the indexer recorded.
  useEnsureLaunchMetadata(chainConfig.chainId, tokenAddress, !token || Boolean(token.launch_metadata) || Boolean(token.cto_at), () => refetchToken());

  const { projectTokenIsToken0 } = usePoolTokenOrder(tokenAddress, chainConfig.wethAddress);

  const { price } = usePoolPrice(
    token?.pool_address as `0x${string}` | undefined,
    projectTokenIsToken0,
    chainConfig.chainId
  );

  const { dexPaid, url: dexUrl } = useDexPaid(chainConfig, tokenAddress, token?.launch_metadata?.dex_paid);
  // Creator-fee launches have no staking pool, so the stake page never lists
  // them for a creator who holds none of their own token — leaving the person
  // entitled to the fees with nowhere in the app that shows or pays them. The
  // token page is where they look, so the panel belongs here too.
  const creatorVault = useCreatorFeeVault(chainConfig, tokenAddress);
  // A vault existing does not mean it is being paid: a switch or a takeover
  // leaves both mappings in place. The position's live target decides.
  const liveTarget = useLiveRewardTarget(chainConfig, tokenAddress, token?.position_id);
  const rewardPanel = chooseRewardPanel({
    vault: creatorVault,
    mode: liveTarget.mode,
    loading: liveTarget.loading,
    vaultLoading: liveTarget.vaultLoading,
    ctoAt: token?.cto_at,
  });
  const moontok = useMoontok(chainConfig, tokenAddress);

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

  // Precomputed hourly candles (see migrations/2026-08-02-candles.sql) back
  // both the chart and these stats now, instead of re-deriving them from
  // token.swaps (capped at the 5000 most recent) on every render — one
  // small, fast, already-cached query instead of client-side math over a
  // potentially large raw array.
  const { data: hourlyCandles } = useCandles(chainConfig, token?.id, "1h");

  const change24h = useMemo(() => {
    if (!token || !hourlyCandles || price === null) return null;
    const launchMs = new Date(token.timestamp).getTime();
    const cutoffMs = Date.now() - 24 * 3600_000;

    if (hourlyCandles.length === 0) {
      // No trade has happened yet at all — fall back to the seeded launch
      // price only if the token is still younger than the 24h window;
      // otherwise there's genuinely no honest baseline to compare against.
      if (launchMs > cutoffMs) {
        const seedMcap = initialMarketCapWeth(projectTokenIsToken0);
        return seedMcap ? ((price * PROJECT_SUPPLY - seedMcap) / seedMcap) * 100 : null;
      }
      return null;
    }

    const latest = hourlyCandles[hourlyCandles.length - 1];
    const old = [...hourlyCandles].reverse().find((c) => c.bucketStart <= cutoffMs);
    if (old) {
      if (!old.close) return null;
      return ((latest.close - old.close) / old.close) * 100;
    }
    if (launchMs <= cutoffMs) return null; // launched >24h ago but no candle before the cutoff — no honest baseline
    const seedMcap = initialMarketCapWeth(projectTokenIsToken0);
    return seedMcap ? ((latest.close - seedMcap) / seedMcap) * 100 : null;
  }, [token, hourlyCandles, price, projectTokenIsToken0]);

  const change1h = useMemo(() => {
    if (!hourlyCandles || hourlyCandles.length < 2) return null;
    const latest = hourlyCandles[hourlyCandles.length - 1];
    const prev = hourlyCandles[hourlyCandles.length - 2];
    if (!prev.close) return null;
    return ((latest.close - prev.close) / prev.close) * 100;
  }, [hourlyCandles]);

  const volume24hUsd = useMemo(() => {
    if (!hourlyCandles || !wethUsdPrice) return null;
    const cutoffMs = Date.now() - 24 * 3600_000;
    const weth = hourlyCandles.filter((c) => c.bucketStart >= cutoffMs).reduce((sum, c) => sum + c.volumeWeth, 0);
    return weth * wethUsdPrice;
  }, [hourlyCandles, wethUsdPrice]);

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

  // After a community takeover the on-chain TokenInfo (immutable, set by the
  // original deployer) would keep showing the rugger's description and links,
  // so everything but the logo comes from launch_metadata, which the takeover
  // replaced with the community's info. The CTO keeps the logo, so it falls
  // back to the on-chain one only if the row has none. There is no community
  // Farcaster link, and the on-chain one is the creator's, so it is dropped.
  const lm = token?.launch_metadata ?? null;
  const mergedMetadata = token?.cto_at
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
        <a
          href={homeHref(chainConfig.slug, subdomain)}
          className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-chrome transition-colors mb-4"
        >
          <ArrowLeft size={15} /> Back
        </a>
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
              feeMode={token?.fee_mode ?? null}
              ctoAt={token?.cto_at ?? null}
              ctoReason={token?.cto_reason ?? null}
              dexUrl={dexUrl}
              moontok={moontok}
            />
            {/* After a takeover the original owner must not edit the project's
                info: it is the community's now. The edit panel stays, though,
                because its "Sign in as admin" path is the only place in the UI
                that calls /api/save-metadata (/admin has no metadata editor).
                With deployer undefined that is the only way in — and
                /api/save-metadata refuses the deployer after a CTO anyway. */}
            {token.cto_at ? (
              <>
                <p className="mb-3 -mt-4 text-xs text-muted">
                  Community takeover on {new Date(token.cto_at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })} — this
                  project&rsquo;s info is managed by Ignition X for its community.
                </p>
                <div className="mb-6">
                  <EditMetadataPanel
                    chain={chainConfig}
                    tokenAddress={token.token_address as `0x${string}`}
                    deployer={undefined}
                    existing={token?.launch_metadata ?? null}
                    onSaved={() => refetchToken()}
                  />
                </div>
              </>
            ) : (
              onChainInfo && (
              <div className="mb-6 -mt-4">
                <EditMetadataPanel
                  chain={chainConfig}
                  tokenAddress={token.token_address as `0x${string}`}
                  deployer={onChainInfo.deployer as `0x${string}`}
                  existing={token?.launch_metadata ?? null}
                  onSaved={() => refetchToken()}
                />
              </div>
              )
            )}
            <MarketCapBar
              marketCapUsd={marketCapUsd}
              ethCollected={ethCollected}
              symbol={token.symbol}
              graduated={token.graduated}
              nativeLabel={chainConfig.nativeCurrencyLabel}
            />

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-10">
              <div className="lg:col-span-2">
                <ChartStatsRow
                  marketCapUsd={marketCapUsd}
                  change1h={change1h}
                  change24h={change24h}
                  volume24hUsd={volume24hUsd}
                />
                <PriceChart chain={chainConfig} launchId={token.id} wethUsdPrice={wethUsdPrice} graduated={token.graduated} />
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
                    wethUsdPrice={wethUsdPrice}
                  />
                </div>
              </div>
              <div>
                {/* Buy / Sell / Burn — spontaneous burning is available to
                    any holder, not just the creator. */}
                <BuySellPanel chain={chainConfig} tokenAddress={tokenAddress} price={price} wethUsdPrice={wethUsdPrice} poolAddress={token.pool_address} />
                <TokenTvlStats
                  stakingTvlUsd={tokenTvl?.stakingTvlUsd ?? null}
                  poolTvlUsd={tokenTvl?.poolTvlUsd ?? null}
                  symbol={token.symbol}
                  wethInPool={tokenTvl?.wethInPool ?? null}
                  tokenInPool={tokenTvl?.tokenInPool ?? null}
                  nativeLabel={chainConfig.nativeCurrencyLabel}
                />
                <TopHoldersMini launchId={token.id} projectTokenIsToken0={projectTokenIsToken0} tokenAddress={tokenAddress} chainId={chainConfig.chainId} />
                {/* Fee claiming is permissionless under the current
                    FeeLocker.sol — anyone can trigger collectAndDistribute,
                    which routes fees to staking/burn per protocol-level
                    parameters. No creator gating needed here anymore. */}
                {/* One panel, not two. Fee Distribution and Creator Fees both
                    describe where this launch's fees go, and showing both on a
                    creator-fee launch put two overlapping answers on the page —
                    the generic one still framed around a staking pool that does
                    not exist here. The burn history it also carried is still on
                    the Burns tab above. */}
                {rewardPanel === "pending" ? (
                  // Neutral placeholder while the live fee target is read, so a
                  // switched project never flashes the creator panel first.
                  <Skeleton className="mt-3 h-40 w-full rounded-panel" />
                ) : rewardPanel === "creator" && creatorVault ? (
                  <CreatorFeePanel
                    chain={chainConfig}
                    vault={creatorVault}
                    symbol={token.symbol}
                    nftTokenId={token.nft_token_id ?? undefined}
                    projectTokenIsToken0={projectTokenIsToken0}
                    positionId={token.position_id ?? undefined}
                    ctoAt={token.cto_at}
                  />
                ) : (
                  <>
                    <ClaimFeesPanel
                      chain={chainConfig}
                      launchId={token.id}
                      positionId={token.position_id ? BigInt(token.position_id) : undefined}
                      tokenAddress={tokenAddress}
                      symbol={token.symbol}
                      projectTokenIsToken0={projectTokenIsToken0}
                    />
                    {creatorVault && (
                      <LegacyVaultNote chain={chainConfig} vault={creatorVault} symbol={token.symbol} ctoAt={token.cto_at} />
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </PageChrome>
  );
}
