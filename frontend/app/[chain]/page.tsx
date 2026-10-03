"use client";

import { useMemo, useState, useEffect } from "react";
import { notFound, useParams } from "next/navigation";
import Image from "next/image";
import { Lock, Radio, Coins, Rocket, Gift, ArrowRight, Users, BarChart3, Send, Droplet, Landmark, TrendingUp, Building2, Calculator, Image as ImageIcon, ShieldCheck } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { getChainConfig } from "@/config/chains";
import { useLaunchesWithStats, EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { TokenCard, TokenCardSkeleton } from "@/components/TokenCard";
import { Ticker } from "@/components/Ticker";
import { TopIgnitor, TopIgnitorSkeleton } from "@/components/TopIgnitor";
import { FilterTabs, FilterKey, SortKey } from "@/components/FilterTabs";
import { FeeSplitBand } from "@/components/FeeSplitBand";
import { FairLaunchBand } from "@/components/FairLaunchBand";
import { RewardsGrid } from "@/components/RewardsGrid";
import { compareChainRowsDesc } from "@/lib/chainOrder";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";
import { ChainBadge } from "@/components/ChainBadge";
import { Button } from "@/components/ui/Button";
import { formatNumber } from "@/lib/format";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useTvlStats } from "@/hooks/useTvlStats";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { AnalyticsModal } from "@/components/AnalyticsModal";

const DIFFERENTIATORS: { icon: LucideIcon; title: string; desc: string }[] = [
  { icon: Lock, title: "LP locked forever", desc: "Every launch seeds a single-sided Uniswap V3 position that's permanently locked — no rug pulls, ever." },
  { icon: Radio, title: "Live DEX from block one", desc: "Real on-chain trading the instant your token launches, no presale, no migration wait." },
  // Was "Fees shared with creators ... route back to whoever launched the
  // token", which was not true of any launch on the platform: creators
  // received nothing from LP fees, which went to burn and staking. It is true
  // now only for launches that pick creator fees, so the copy describes the
  // choice rather than promising one side of it.
  { icon: Coins, title: "You choose where fees go", desc: "Half of every trade's LP fees burns supply and funds the platform. The other half either pays holders who stake your token, or comes to you — decided when you launch." },
  { icon: Rocket, title: "First-buy at launch", desc: "Seed your own token the moment it deploys, in the same transaction as the launch itself." },
];

// "board" isn't a real feature route — it just scrolls to the board section
// further down this same page, since Trending is a lens on that list rather
// than its own destination.
// RWA has no `feature` route yet (task #38 is still an admin-only scaffold —
// see app/[chain]/rwa/page.tsx) — omitted here entirely, the render loop
// below treats a missing `feature` as "no link, just a coming-soon card".
const VALUE_PROPS: { icon: LucideIcon; title: string; desc: string; feature?: string }[] = [
  { icon: Rocket, title: "Launch Pad", desc: "Launch fair, community-first tokens.", feature: "create" },
  { icon: Send, title: "Multi-Sender", desc: "Send tokens to multiple wallets in one click.", feature: "disperse" },
  { icon: Droplet, title: "LP Pool", desc: "Add or remove liquidity and earn rewards.", feature: "pool" },
  { icon: Landmark, title: "Cross-Chain Swap", desc: "Bridge and swap from any chain, straight into any token.", feature: "swap" },
  { icon: Lock, title: "Staking", desc: "Stake tokens, earn yield and bonuses — on launches that chose it.", feature: "stake" },
  { icon: TrendingUp, title: "Trending", desc: "Discover top tokens & trends in real-time.", feature: "board" },
  // Not a real CHAIN_FEATURES entry (no subdomain) — same "board" treatment
  // below, hardcoded to a plain chain-scoped path instead of featureHref.
  { icon: Calculator, title: "Profit Calculator", desc: "Simulate your returns before you buy.", feature: "calculator" },
  // Split from the old single "NFT/RWA" tile now that the NFT launchpad
  // (Phase 2) actually has a real destination — RWA (Phase 3) stays a
  // separate, still-unbuilt tile rather than folding both under one link
  // with stale/misleading copy.
  { icon: ImageIcon, title: "NFT Launchpad", desc: "Mint fixed-price collections, resell on the marketplace.", feature: "nft" },
  { icon: Building2, title: "RWA", desc: "Tokenize real-world assets — coming soon." },
];

const TRUST_STATS: { icon: LucideIcon; label: string; sub: string }[] = [
  { icon: Lock, label: "Liquidity locked", sub: "Always secured" },
  { icon: Users, label: "Tokens launched", sub: "Quality over quantity" },
  { icon: Coins, label: "Chain supported", sub: "" },
];

const HOW_STEPS = [
  { n: "1", title: "Launch fair", desc: "Ship straight onto a real Uniswap V3 pool — no presale, no team bag, and no snipe edge, because the chain has no mempool to snipe from. Gas-only." },
  { n: "2", title: "Liquidity locks forever", desc: "The LP mints straight to FeeLocker on block one. No withdraw, no transfer — un-ruggable, and you can prove it on-chain." },
  { n: "3", title: "Fees come home", desc: "Every trade's LP fees burn supply and fund the platform, and the rest goes where you chose at launch — a staking pool for your holders, or your own wallet to claim. Nobody's discretionary cut sits in the middle." },
];

export default function ChainListingPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const { launches, topIgnitor, isLoading, isError } = useLaunchesWithStats(chainConfig);

  // Same WETH price feed the enriched launch list uses — needed to price
  // swap volume in USD inside the analytics modal.
  const { data: wethPrices } = useTokenPrices([
    { address: chainConfig.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const wethUsdPrice = wethPrices?.[chainConfig.wethAddress.toLowerCase()];

  const [filter, setFilter] = useState<FilterKey>("trending");
  const [sort, setSort] = useState<SortKey>("mc");
  const [search, setSearch] = useState("");
  const [analyticsOpen, setAnalyticsOpen] = useState(false);

  // Platform-wide stats, derived from the same enriched launch list —
  // no extra queries needed.
  const platformStats = useMemo(() => {
    const totalLaunches = launches.length;
    const totalMcUsd = launches.reduce((sum, l) => sum + (l.marketCapUsd ?? 0), 0);
    return { totalLaunches, totalMcUsd };
  }, [launches]);

  // Each token's own USD price, derived from the market cap this same
  // enriched list already computed (marketCapUsd / PROJECT_SUPPLY) rather
  // than re-deriving it from a second tick/price fetch.
  const tokenUsdPriceByAddress = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const l of launches) {
      map.set(l.token_address.toLowerCase(), l.marketCapUsd != null ? l.marketCapUsd / PROJECT_SUPPLY : null);
    }
    return map;
  }, [launches]);

  // byAddress is already computed for every launch on this page, so the
  // per-card LP figures below cost no additional reads.
  const { platformPoolTvlUsd, platformStakingTvlUsd, byAddress: tvlByAddress } =
    useTvlStats(chainConfig, launches, wethUsdPrice, tokenUsdPriceByAddress);

  const filtered = useMemo(() => {
    let list: EnrichedLaunch[] = launches;

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (l) => l.name.toLowerCase().includes(q) || l.symbol.toLowerCase().includes(q) || l.token_address.toLowerCase().includes(q)
      );
    }

    if (filter === "trending") list = [...list].sort((a, b) => b.swapCount24h - a.swapCount24h);
    else if (filter === "new") list = list.filter((l) => l.status === "new");
    else if (filter === "graduating") list = list.filter((l) => l.status === "graduating");
    else if (filter === "graduated") list = list.filter((l) => l.status === "graduated");

    if (filter === "all") {
      // "All" is ranked by last activity, not by the sort dropdown.
      list = [...list].sort((a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime());
    } else if (filter !== "trending") {
      list = [...list].sort((a, b) => {
        if (sort === "mc") return (b.marketCapUsd ?? 0) - (a.marketCapUsd ?? 0);
        // Chain order, not timestamp order — see lib/chainOrder.ts.
        if (sort === "age") return compareChainRowsDesc(a, b);
        if (sort === "bonding") return b.bondingPct - a.bondingPct;
        if (sort === "change") return (b.change24h ?? -Infinity) - (a.change24h ?? -Infinity);
        return 0;
      });
    }

    return list;
  }, [launches, filter, sort, search]);

  const tickerItems = useMemo(
    () => launches.slice(0, 20).map((l) => ({ symbol: l.symbol, change: l.change24h })),
    [launches]
  );

  // Paged, not virtualised.
  //
  // This was a TanStack virtualizer inside a fixed h-[75vh] overflow-auto box,
  // which is what put a second scrollbar in the middle of the page. Thirty
  // cards render fine on their own, so the virtualizer was buying nothing that
  // a page limit does not buy more simply — and it was the only reason the
  // container needed a fixed height at all.
  const PER_PAGE = 30;
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  // Clamped rather than reset: changing a filter can shrink the list below the
  // current page, and landing on an empty page reads as "no results".
  const currentPage = Math.min(page, pageCount - 1);
  const pageItems = filtered.slice(currentPage * PER_PAGE, currentPage * PER_PAGE + PER_PAGE);

  // Back to the first page whenever the list itself changes, so a search does
  // not silently return results on a page nobody is looking at.
  useEffect(() => {
    setPage(0);
  }, [filter, sort, search]);

  return (
    <PageChrome>
      <Ticker items={tickerItems} />
      <Nav activeChainSlug={chainConfig.slug} />

      <main>
        {/* The hero sits straight on PageChrome's circuit board — the badge on
            its board is the artwork, so there is no photo or video behind it.
            `isolate` stays on sections with -z-* children further down:
            without it they join the root stacking context and paint BEHIND
            PageChrome's opaque fixed .bg-board layer (z-index -2). */}
        <section className="relative isolate overflow-hidden pt-14 pb-10 md:pt-16 md:pb-14">
          <div className="max-w-6xl mx-auto px-4 w-full">
            <div className="grid lg:grid-cols-[1fr_auto] gap-8 lg:gap-12 items-center">
              <div className="min-w-0">
                <Reveal mode="mount" delayMs={0} className="mb-4">
                  <ChainBadge chainName={chainConfig.name} />
                </Reveal>
                <Reveal
                  mode="mount"
                  delayMs={80}
                  className="inline-flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.28em] text-silver mb-3"
                >
                  <span className="w-6 h-px bg-silver" />
                  Launchpad for the people
                </Reveal>
                <Reveal mode="mount" delayMs={160}>
                  <h1 className="font-display font-black uppercase text-5xl md:text-6xl leading-[0.95] mb-4">
                    <span className="text-chrome">Launch. Trade.</span> <span className="text-ignite-metal">HODL.</span>
                  </h1>
                </Reveal>
                {/* The one differentiator that isn't ours to build — it comes from
                    the chain underneath. Full explanation lives in FairLaunchBand
                    further down; this is the headline version. */}
                <Reveal mode="mount" delayMs={220} className="mb-4">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-silver/25 bg-white/[0.04] px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-silver">
                    <ShieldCheck size={13} className="text-green" />
                    No mempool · first come, first served — sniping &amp; sandwiching impossible
                  </span>
                </Reveal>
                <Reveal mode="mount" delayMs={260} className="text-cream max-w-xl mb-6 text-base">
                  Fair Launch: Experience fair, liquidity-backed token launches with verified analytics,
                  authentic assets, and automated revenue-sharing to reward holders and fund developers.
                </Reveal>
                <Reveal mode="mount" delayMs={360} className="flex gap-3 mb-2 lg:mb-0 flex-wrap">
                  <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green">
                    Launch a token <ArrowRight size={16} />
                  </Button>
                  <Button href={featureHref("stake", chainConfig.slug, subdomain)} variant="ghost">
                    <Gift size={16} /> Holder rewards
                  </Button>
                </Reveal>
              </div>

              {/* First in the DOM order on mobile would push the headline
                  below the fold; order-first keeps it above the text only
                  where it is small. */}
              <Reveal mode="mount" delayMs={120} className="order-first lg:order-none justify-self-center">
                <Image
                  src="/brand/ignitionx-logo-512.webp"
                  alt="Ignition X — Launchpad for the people"
                  width={420}
                  height={420}
                  priority
                  className="w-44 sm:w-56 lg:w-[400px] h-auto drop-shadow-[0_18px_32px_rgba(0,0,0,0.75)]"
                />
              </Reveal>
            </div>
            <div className="mb-8" />

            <Reveal
              mode="mount"
              delayMs={400}
              className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 mb-8 max-w-6xl"
            >
              {VALUE_PROPS.map((v) => {
                if (!v.feature) {
                  // No destination yet (RWA) — render as a plain, non-clickable
                  // card instead of a dead/placeholder link.
                  return (
                    <div
                      key={v.title}
                      className="flex flex-col items-center text-center gap-1.5 p-4 rounded-panel border border-line bg-grad-panel opacity-70"
                    >
                      <v.icon className="text-silver mb-1" size={26} strokeWidth={2} />
                      <div className="font-display font-bold uppercase text-xs tracking-wide">{v.title}</div>
                      <div className="text-[11px] text-muted leading-snug">{v.desc}</div>
                    </div>
                  );
                }
                const href =
                  v.feature === "board"
                    ? "#board"
                    : v.feature === "calculator"
                    ? `/${chainConfig.slug}/calculator`
                    : featureHref(v.feature, chainConfig.slug, subdomain);
                return (
                  <a
                    key={v.title}
                    href={href}
                    className="group flex flex-col items-center text-center gap-1.5 p-4 rounded-panel border border-line bg-grad-panel transition-all duration-300 hover:-translate-y-1 hover:border-silver hover:shadow-goldGlow"
                  >
                    <v.icon className="text-silver mb-1 transition-colors group-hover:text-chrome" size={26} strokeWidth={2} />
                    <div className="font-display font-bold uppercase text-xs tracking-wide">{v.title}</div>
                    <div className="text-[11px] text-muted leading-snug">{v.desc}</div>
                  </a>
                );
              })}
            </Reveal>

            <Reveal
              mode="mount"
              delayMs={460}
              className="grid grid-cols-3 gap-4 sm:gap-6 p-5 sm:p-6 rounded-panel border border-line bg-grad-panel max-w-2xl"
            >
              {TRUST_STATS.map((s, i) => {
                const value = i === 0 ? "100%" : i === 1 ? formatNumber(platformStats.totalLaunches) : "1";
                const sub = i === 2 ? chainConfig.name : s.sub;
                return (
                  <div key={s.label} className="text-center">
                    <s.icon className="mx-auto mb-1.5 text-silver" size={22} strokeWidth={2} />
                    <div className="font-display font-black text-2xl sm:text-3xl text-chrome leading-none">{value}</div>
                    <div className="text-[11px] uppercase tracking-wide font-bold mt-1.5">{s.label}</div>
                    <div className="text-[11px] text-muted mt-0.5">{sub}</div>
                  </div>
                );
              })}
            </Reveal>
          </div>
        </section>

        {/* Manifesto strip */}
        <section className="border-t border-line py-10 text-center">
          <div className="max-w-3xl mx-auto px-4">
            <p className="font-display font-black uppercase text-2xl md:text-3xl leading-tight">
              Built for builders.<br />
              <span className="text-chrome">Backed by the people.</span>
            </p>
            <p className="text-muted text-sm mt-2 uppercase tracking-wide">
              Transparent. Secure. Community-First.
            </p>
          </div>
        </section>

        {/* BOARD */}
        <section id="board" className="border-t border-line bg-bg-2/60">
          <div className="max-w-6xl mx-auto px-4 py-10 md:py-14">
            <Reveal className="flex items-end justify-between gap-4 flex-wrap mb-6">
              <div>
                <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-1 inline-flex items-center gap-2"><span className="pulse-dot" />Live on the chain</div>
                <h2 className="font-display font-black uppercase text-2xl md:text-3xl leading-[0.95]">The board never sleeps.</h2>
              </div>
              <div className="flex gap-2 flex-wrap">
                <button
                  onClick={() => setAnalyticsOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-extrabold border border-line text-muted hover:text-chrome hover:border-silver transition-colors"
                >
                  <BarChart3 size={16} strokeWidth={2.5} /> Analytics
                </button>
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green" size="sm">＋ Start a new coin</Button>
              </div>
            </Reveal>

            <Reveal delayMs={80}>
              <FilterTabs filter={filter} onFilter={setFilter} sort={sort} onSort={setSort} search={search} onSearch={setSearch} />
            </Reveal>

            {isLoading && (
              <div className="mb-4">
                <TopIgnitorSkeleton />
              </div>
            )}
            {topIgnitor && (
              <Reveal delayMs={120} className="mb-4">
                <TopIgnitor chain={chainConfig} launch={topIgnitor} wethUsdPrice={wethUsdPrice} />
              </Reveal>
            )}

            {isLoading && (
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <TokenCardSkeleton key={i} />
                ))}
              </div>
            )}
            {isError && <p role="alert" className="text-red-400">Couldn't reach Supabase. Check your env vars and RLS policies.</p>}

            {!isLoading && filtered.length === 0 && (
              <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
                <p className="text-muted mb-4">
                  {search ? "No tokens match your search." : "No projects match this filter yet."}
                </p>
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green" size="sm">Launch one</Button>
              </div>
            )}

            {filtered.length > 0 && (
              <>
                {/* Three across on desktop, and the grid grows with its content
                    — no fixed height, so the page scrolls as one thing instead
                    of nesting a scrollbar inside another. */}
                <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                  {pageItems.map((launch) => (
                    <TokenCard
                      key={launch.id}
                      chain={chainConfig}
                      launch={launch}
                      wethUsdPrice={wethUsdPrice}
                      tvl={tvlByAddress.get(launch.token_address.toLowerCase())}
                    />
                  ))}
                </div>

                {pageCount > 1 && (
                  <div className="flex items-center justify-center gap-3 mt-6">
                    <button
                      type="button"
                      onClick={() => setPage(currentPage - 1)}
                      disabled={currentPage === 0}
                      className="text-xs font-bold uppercase tracking-wide px-3 py-1.5 rounded-full border border-line text-muted hover:text-cream hover:border-silver disabled:opacity-30 disabled:hover:text-muted disabled:hover:border-line transition-colors"
                    >
                      Previous
                    </button>
                    <span className="text-xs text-muted font-mono">
                      {currentPage + 1} / {pageCount}
                      <span className="hidden sm:inline"> · {filtered.length} projects</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setPage(currentPage + 1)}
                      disabled={currentPage >= pageCount - 1}
                      className="text-xs font-bold uppercase tracking-wide px-3 py-1.5 rounded-full border border-line text-muted hover:text-cream hover:border-silver disabled:opacity-30 disabled:hover:text-muted disabled:hover:border-line transition-colors"
                    >
                      Next
                    </button>
                  </div>
                )}
              </>
            )}

            <Reveal delayMs={100} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-10 pt-10 border-t border-line">
              {DIFFERENTIATORS.map((d) => (
                <div key={d.title} className="border border-line rounded-panel bg-grad-panel p-4 transition-all duration-300 hover:-translate-y-1 hover:border-silver hover:shadow-goldGlow">
                  <d.icon className="mb-2 text-silver" size={24} strokeWidth={2} />
                  <h3 className="font-display font-bold text-sm mb-1 uppercase tracking-wide">{d.title}</h3>
                  <p className="text-xs text-muted">{d.desc}</p>
                </div>
              ))}
            </Reveal>
          </div>
        </section>

        {/* Brand banner */}
        <section className="border-t border-line">
          <div className="max-w-6xl mx-auto px-4 py-6">
            <Reveal>
              <div className="rounded-panel overflow-hidden border border-line shadow-panel">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/brand/ignitionx-banner-1600.webp"
                  alt="Ignition X — Launchpad for the people"
                  className="w-full h-auto object-cover"
                  loading="lazy"
                />
              </div>
            </Reveal>
          </div>
        </section>

        {/* How it works */}
        <section className="border-t border-line py-16 md:py-20">
          <div className="max-w-6xl mx-auto px-4">
            <Reveal>
              <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">The exchange</div>
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95]">
                <span className="text-chrome">Take from the rigged game.</span><br />Hand it to the <span className="text-ignite">People</span>.
              </h2>
            </Reveal>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 mt-10 items-center">
              <Reveal delayMs={100} className="grid gap-3">
                {HOW_STEPS.map((s) => (
                  <div
                    key={s.n}
                    className="grid grid-cols-[48px_1fr] gap-4 p-5 border border-line rounded-panel bg-grad-panel transition-all duration-200 hover:border-silver hover:translate-x-1"
                  >
                    <div className="font-display font-black text-2xl text-chrome grid place-items-center border border-line rounded-xl bg-bg/70">
                      {s.n}
                    </div>
                    <div>
                      <h4 className="font-display font-bold uppercase tracking-wide text-base mb-1">{s.title}</h4>
                      <p className="text-sm text-muted">{s.desc}</p>
                    </div>
                  </div>
                ))}
              </Reveal>
              <Reveal delayMs={200}>
                <div className="rounded-panel overflow-hidden border border-line shadow-panel">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src="/brand/ignitionx-banner-1600.webp"
                    alt="Ignition X banner: a chrome rocket with a blue flame launching from a metallic X above the words IGNITION X"
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                </div>
              </Reveal>
            </div>
          </div>
        </section>

        <FairLaunchBand chain={chainConfig} />

        <FeeSplitBand chain={chainConfig} />

        {/* Rewards teaser */}
        <section className="relative isolate overflow-hidden border-t border-line">
          <div
            className="absolute inset-0 -z-20 bg-cover bg-center opacity-30"
            style={{ backgroundImage: "url('/brand/ignitionx-banner-1600.webp')" }}
            aria-hidden="true"
          />
          <div
            className="absolute inset-0 -z-10"
            style={{ background: "linear-gradient(180deg, #0A0D11, rgba(10,13,17,.82) 40%, #0A0D11)" }}
            aria-hidden="true"
          />
          <div className="max-w-6xl mx-auto px-4 py-20 md:py-24">
            <Reveal className="mb-8">
              <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-gold mb-2 inline-flex items-center gap-1.5">
                <Gift size={13} /> Holder rewards
              </div>
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95]">
                Hold coins.<br /><span className="text-gold">Get paid.</span>
              </h2>
            </Reveal>
            <RewardsGrid chain={chainConfig} />
          </div>
        </section>

        {/* Final CTA */}
        <section className="relative isolate overflow-hidden border-t border-line text-center">
          <div
            className="absolute inset-0 -z-10 bg-cover bg-center opacity-20"
            style={{ backgroundImage: "url('/brand/ignitionx-banner-1600.webp')" }}
            aria-hidden="true"
          />
          {/* Dark pool behind the centered copy so the chrome rocket never competes with the headline. */}
          <div
            className="absolute inset-0 -z-10"
            style={{ background: "radial-gradient(ellipse 60% 70% at 50% 45%, rgba(10,13,17,.75), rgba(10,13,17,0) 100%)" }}
            aria-hidden="true"
          />
          <div className="relative max-w-6xl mx-auto px-4 py-20 md:py-24">
            <Reveal className="max-w-xl mx-auto">
              <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">Your turn</div>
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95] mb-4">
                <span className="text-chrome">Light the fuse.</span>
              </h2>
              <p className="text-muted mb-6">Gas-only launch. Locked liquidity. Fees that come home.</p>
              <div className="flex gap-3 justify-center flex-wrap">
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green">
                  Launch a token <ArrowRight size={16} />
                </Button>
                <Button href={featureHref("swap", chainConfig.slug, subdomain)} variant="ghost">Swap tokens</Button>
              </div>
            </Reveal>
          </div>
        </section>
      </main>

      <AnalyticsModal
        open={analyticsOpen}
        onClose={() => setAnalyticsOpen(false)}
        chain={chainConfig}
        wethUsdPrice={wethUsdPrice}
        totalMcUsd={platformStats.totalMcUsd}
        poolTvlUsd={platformPoolTvlUsd}
        stakingTvlUsd={platformStakingTvlUsd}
      />
    </PageChrome>
  );
}
