"use client";

import { useEffect, useMemo, useState } from "react";
import { notFound, useParams, useSearchParams } from "next/navigation";
import { BarChart3, ArrowRight } from "lucide-react";
import { getChainConfig } from "@/config/chains";
import { useLaunchesWithStats } from "@/hooks/useLaunchesWithStats";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useTvlStats } from "@/hooks/useTvlStats";
import { usePlatformStats } from "@/hooks/home/usePlatformStats";
import { useRecentTrades } from "@/hooks/home/useRecentTrades";
import { useWhitelistCounts } from "@/hooks/home/useWhitelistCounts";
import { TokenCard, TokenCardSkeleton } from "@/components/TokenCard";
import { Ticker } from "@/components/Ticker";
import { AdminRpcUsageBar } from "@/components/admin/AdminRpcUsageBar";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";
import { Button } from "@/components/ui/Button";
import { AnalyticsModal } from "@/components/AnalyticsModal";
import { HomeHero } from "@/components/home/HomeHero";
import { TrendingStrip } from "@/components/home/TrendingStrip";
import { Spotlight } from "@/components/home/Spotlight";
import { LiveTrades } from "@/components/home/LiveTrades";
import { BoardFilters } from "@/components/home/BoardFilters";
import { TokenTable } from "@/components/home/TokenTable";
import { LaunchYourWay } from "@/components/home/LaunchYourWay";
import { FeeRoutingDiagram } from "@/components/home/FeeRoutingDiagram";
import { EarnSection } from "@/components/home/EarnSection";
import { ToolsGrid } from "@/components/home/ToolsGrid";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { clearFilters, hasActiveFilters, parseBoardParams, serializeBoardParams, type BoardParams } from "@/lib/home/boardParams";
import { boardPairs, filterLaunches } from "@/lib/home/filterLaunches";

const PAGE_STEP = 30;

export default function ChainListingPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const searchParams = useSearchParams();
  const { launches, isLoading, isError } = useLaunchesWithStats(chainConfig);
  const { data: wethPrices } = useTokenPrices([
    { address: chainConfig.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const ethUsd = wethPrices?.[chainConfig.wethAddress.toLowerCase()];
  const { data: stats } = usePlatformStats(chainConfig);
  const { trades } = useRecentTrades(chainConfig);
  const whitelistCounts = useWhitelistCounts(chainConfig, launches.filter((l) => l.version === 2).map((l) => l.id));
  const [analyticsOpen, setAnalyticsOpen] = useState(false);

  // Board state lives in the query string (shareable, survives a reload).
  const board: BoardParams = useMemo(() => parseBoardParams(new URLSearchParams(searchParams?.toString() ?? "")), [searchParams]);
  const setBoard = (p: BoardParams) => {
    const qs = serializeBoardParams(p);
    // history.replaceState updates useSearchParams without a server round trip (Next 14.1+): no request per change,
    // and the URL is current before the next debounced search fires.
    window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}#board`);
  };

  const filtered = useMemo(() => filterLaunches(launches, board, Date.now()), [launches, board]);
  const pairs = useMemo(() => boardPairs(launches, chainConfig.nativeCurrencyLabel), [launches, chainConfig.nativeCurrencyLabel]);
  const launchesByAddress = useMemo(() => new Map(launches.map((l) => [l.token_address.toLowerCase(), l])), [launches]);

  const [shown, setShown] = useState(PAGE_STEP);
  useEffect(() => setShown(PAGE_STEP), [board]);
  const pageItems = filtered.slice(0, shown);

  // Same per-card LP data and platform totals as before, for the cards and the analytics modal.
  const tokenUsdPriceByAddress = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const l of launches) m.set(l.token_address.toLowerCase(), l.marketCapUsd != null ? l.marketCapUsd / PROJECT_SUPPLY : null);
    return m;
  }, [launches]);
  const { platformPoolTvlUsd, platformStakingTvlUsd, byAddress: tvlByAddress } = useTvlStats(chainConfig, launches, ethUsd, tokenUsdPriceByAddress);
  const totalMcUsd = useMemo(() => launches.reduce((s, l) => s + (l.marketCapUsd ?? 0), 0), [launches]);
  const tickerItems = useMemo(() => launches.slice(0, 20).map((l) => ({ symbol: l.symbol, change: l.change24h })), [launches]);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      {/* The nav is fixed; the ticker starts just below it (Nav publishes its height as --nav-h). */}
      <div style={{ marginTop: "var(--nav-h, 64px)" }}>
        <Ticker items={tickerItems} />
      </div>
      <main>
        <HomeHero chain={chainConfig} stats={stats} ethUsd={ethUsd} />
        <TrendingStrip chain={chainConfig} launches={launches} />
        <section className="max-w-6xl mx-auto px-4 pb-10 grid lg:grid-cols-2 gap-3">
          <Spotlight chain={chainConfig} launches={launches} whitelistCounts={whitelistCounts} ethUsd={ethUsd} />
          <LiveTrades chain={chainConfig} trades={trades} launchesByAddress={launchesByAddress} ethUsd={ethUsd} />
        </section>

        <section id="board" className="border-t border-line bg-bg-2/60 scroll-mt-20">
          <div className="max-w-6xl mx-auto px-4 py-10 md:py-14">
            <Reveal className="flex items-end justify-between gap-4 flex-wrap mb-6">
              <h2 className="font-display font-black uppercase text-2xl md:text-3xl leading-[0.95]">The board</h2>
              <div className="flex gap-2 flex-wrap">
                <button onClick={() => setAnalyticsOpen(true)} className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-extrabold border border-line text-muted hover:text-chrome hover:border-silver transition-colors">
                  <BarChart3 size={16} strokeWidth={2.5} /> Analytics
                </button>
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green" size="sm">＋ Start a new coin</Button>
              </div>
            </Reveal>
            <BoardFilters params={board} onChange={setBoard} pairs={pairs} count={filtered.length} />

            {isLoading && (
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => <TokenCardSkeleton key={i} />)}
              </div>
            )}
            {isError && <p role="alert" className="text-red-400">Couldn&apos;t load the board. Try again in a moment.</p>}
            {!isLoading && !isError && filtered.length === 0 && (
              <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
                {hasActiveFilters(board) ? (
                  <>
                    <p className="text-muted mb-4">No coins match these filters.</p>
                    <button onClick={() => setBoard(clearFilters(board))} className="text-sm text-gold-lite hover:text-gold">Clear filters</button>
                  </>
                ) : (
                  <>
                    <p className="text-muted mb-4">No coins here yet.</p>
                    <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green" size="sm">Launch one</Button>
                  </>
                )}
              </div>
            )}
            {pageItems.length > 0 && (board.view === "table" ? (
              <TokenTable chain={chainConfig} launches={filtered} limit={shown} ethUsd={ethUsd} />
            ) : (
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                {pageItems.map((l) => (
                  <TokenCard key={l.id} chain={chainConfig} launch={l} wethUsdPrice={ethUsd}
                    tvl={tvlByAddress.get(l.token_address.toLowerCase())} whitelistCount={whitelistCounts.get(l.id)} />
                ))}
              </div>
            ))}
            {filtered.length > shown && (
              <div className="flex justify-center mt-6">
                <button onClick={() => setShown((n) => n + PAGE_STEP)} className="text-xs font-bold uppercase tracking-wide px-4 py-2 rounded-full border border-line text-muted hover:text-cream hover:border-silver">
                  Show more ({filtered.length - shown} left)
                </button>
              </div>
            )}
          </div>
        </section>

        <LaunchYourWay chain={chainConfig} />
        <FeeRoutingDiagram nativeLabel={chainConfig.nativeCurrencyLabel} />
        <EarnSection chain={chainConfig} />
        <ToolsGrid chain={chainConfig} />

        <section className="border-t border-line text-center">
          <div className="max-w-6xl mx-auto px-4 py-16">
            <Reveal className="max-w-xl mx-auto">
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95] mb-4"><span className="text-chrome">Light the fuse.</span></h2>
              <div className="flex gap-3 justify-center flex-wrap">
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green">Launch a token <ArrowRight size={16} /></Button>
                <Button href={featureHref("swap", chainConfig.slug, subdomain)} variant="ghost">Swap</Button>
              </div>
            </Reveal>
          </div>
        </section>
      </main>

      {/* Floating (the nav is fixed and would cover an in-flow strip); admins only, nothing for anyone else. */}
      <AdminRpcUsageBar />
      <AnalyticsModal open={analyticsOpen} onClose={() => setAnalyticsOpen(false)} chain={chainConfig} wethUsdPrice={ethUsd}
        totalMcUsd={totalMcUsd} poolTvlUsd={platformPoolTvlUsd} stakingTvlUsd={platformStakingTvlUsd} />
    </PageChrome>
  );
}
