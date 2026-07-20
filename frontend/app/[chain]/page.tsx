"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import { notFound, useParams } from "next/navigation";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getChainConfig } from "@/config/chains";
import { useLaunchesWithStats, EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { TokenCard } from "@/components/TokenCard";
import { Ticker } from "@/components/Ticker";
import { MostWanted } from "@/components/MostWanted";
import { FilterTabs, FilterKey, SortKey } from "@/components/FilterTabs";
import { FeeSplitBand } from "@/components/FeeSplitBand";
import { HeroFX } from "@/components/HeroFX";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";
import { ChainBadge } from "@/components/ChainBadge";
import { Button } from "@/components/ui/Button";
import { formatCompactUsd, formatNumber } from "@/lib/format";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

const DIFFERENTIATORS = [
  { icon: "🔒", title: "LP locked forever", desc: "Every launch seeds a single-sided Uniswap V3 position that's permanently locked — no rug pulls, ever." },
  { icon: "🟢", title: "Live DEX from block one", desc: "Real on-chain trading the instant your token launches, no presale, no migration wait." },
  { icon: "💰", title: "Fees shared with creators", desc: "Swap fees route back to whoever launched the token via FeeLocker, split automatically with the platform." },
  { icon: "🚀", title: "First-buy at launch", desc: "Seed your own token the moment it deploys, in the same transaction as the launch itself." },
];

const HOW_STEPS = [
  { n: "1", title: "Launch fair", desc: "Ship straight onto a real Uniswap V3 pool — no presale, no team bag, no snipe edge. Gas-only." },
  { n: "2", title: "Liquidity locks forever", desc: "The LP mints straight to FeeLocker on block one. No withdraw, no transfer — un-ruggable, and you can prove it on-chain." },
  { n: "3", title: "Fees come home", desc: "Every trade's LP fees split between burning supply and paying the staking pool. Nobody's discretionary cut sits in the middle." },
];

export default function ChainListingPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const { launches, mostWanted, isLoading, isError } = useLaunchesWithStats(chainConfig);

  const [filter, setFilter] = useState<FilterKey>("trending");
  const [sort, setSort] = useState<SortKey>("mc");
  const [search, setSearch] = useState("");

  // Platform-wide stats, derived from the same enriched launch list —
  // no extra queries needed.
  const platformStats = useMemo(() => {
    const totalLaunches = launches.length;
    const totalTvlEth = launches.reduce((sum, l) => sum + (l.ethCollected ?? 0), 0);
    const totalMcUsd = launches.reduce((sum, l) => sum + (l.marketCapUsd ?? 0), 0);
    return { totalLaunches, totalTvlEth, totalMcUsd };
  }, [launches]);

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
        if (sort === "age") return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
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

  // Subtle parallax on the hero art — mirrors the mockup's pointermove hook,
  // done via direct style writes so it doesn't trigger a re-render per pixel.
  const heroRef = useRef<HTMLElement>(null);
  const artRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const hero = heroRef.current;
    const art = artRef.current;
    if (!hero || !art) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const onMove = (e: PointerEvent) => {
      const r = hero.getBoundingClientRect();
      const x = e.clientX / r.width - 0.5;
      const y = e.clientY / r.height - 0.5;
      art.style.transform = `translate(${-x * 16}px, ${-y * 12}px) scale(1.06)`;
    };
    hero.addEventListener("pointermove", onMove);
    return () => hero.removeEventListener("pointermove", onMove);
  }, []);

  const parentRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);

  useEffect(() => {
    const update = () => setColumns(window.innerWidth >= 1024 ? 2 : 1);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const rowCount = Math.ceil(filtered.length / columns);
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 150,
    overscan: 6,
  });

  return (
    <PageChrome>
      <Ticker items={tickerItems} />
      <Nav activeChainSlug={chainConfig.slug} />

      <main>
        {/* `isolate` is load-bearing on every section with -z-* children:
            without it they join the root stacking context and paint BEHIND
            PageChrome's opaque fixed .bg-forest layer (z-index -2). */}
        <section ref={heroRef} className="relative isolate overflow-hidden min-h-[82vh] flex items-center pt-24 pb-16">
          <div
            ref={artRef}
            className="absolute -inset-[6%] -z-20 bg-cover bg-[center_top] will-change-transform"
            style={{ backgroundImage: "url('/hx-art/hero-forest.jpg')" }}
            aria-hidden="true"
          />
          <div
            className="absolute inset-0 -z-10"
            style={{
              background:
                "linear-gradient(90deg, #04060A 4%, rgba(4,6,10,.62) 38%, rgba(4,6,10,.18) 70%, rgba(4,6,10,.05) 100%), linear-gradient(0deg, #04060A 2%, transparent 40%)",
            }}
            aria-hidden="true"
          />
          <HeroFX />

          <div className="max-w-6xl mx-auto px-4 w-full">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
              <div className="lg:col-span-2 flex flex-col justify-center">
                <Reveal mode="mount" delayMs={0} className="flex mb-4">
                  <ChainBadge chainName={chainConfig.name} />
                </Reveal>
                <Reveal
                  mode="mount"
                  delayMs={80}
                  className="inline-flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.28em] text-green mb-3"
                >
                  <span className="w-6 h-px bg-green" />
                  Launchpad for the people
                </Reveal>
                <Reveal mode="mount" delayMs={160}>
                  <h1 className="font-display font-black uppercase text-5xl md:text-6xl leading-[0.95] mb-4">
                    Launch. Trade. <span className="text-green">Hold.</span>
                  </h1>
                </Reveal>
                <Reveal mode="mount" delayMs={260} className="text-muted max-w-xl mb-6 text-base">
                  Fair-launch tokens on {chainConfig.name}, seeded with locked Uniswap V3 liquidity from block one — no presale, no team bag, no snipe edge. Steal from the rig — give it to the builders.
                </Reveal>
                <Reveal mode="mount" delayMs={360} className="flex gap-3 mb-8">
                  <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green">Launch a token →</Button>
                  <Button href={featureHref("swap", chainConfig.slug, subdomain)} variant="ghost">Swap tokens</Button>
                </Reveal>
                <Reveal mode="mount" delayMs={460} className="flex gap-8 flex-wrap">
                  <div>
                    <div className="font-display font-black text-3xl text-green leading-none">{formatNumber(platformStats.totalLaunches)}</div>
                    <div className="text-[11px] uppercase tracking-wide text-muted font-bold mt-1">Projects launched</div>
                  </div>
                  <div>
                    <div className="font-display font-black text-3xl text-green leading-none">{platformStats.totalTvlEth.toFixed(2)} {chainConfig.nativeCurrencyLabel}</div>
                    <div className="text-[11px] uppercase tracking-wide text-muted font-bold mt-1">Total value locked</div>
                  </div>
                  <div>
                    <div className="font-display font-black text-3xl text-gold leading-none">{formatCompactUsd(platformStats.totalMcUsd)}</div>
                    <div className="text-[11px] uppercase tracking-wide text-muted font-bold mt-1">Market cap generated</div>
                  </div>
                </Reveal>
              </div>

              {mostWanted && (
                <Reveal mode="mount" delayMs={240}>
                  <MostWanted chain={chainConfig} launch={mostWanted} />
                </Reveal>
              )}
            </div>
          </div>
        </section>

        <div className="max-w-6xl mx-auto px-4 pb-16">
        <Reveal className="mb-10 mt-10">
          <h2 className="font-display font-bold uppercase text-xl mb-4">
            Why launch on <span className="text-green">{chainConfig.name}</span>
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {DIFFERENTIATORS.map((d) => (
              <div key={d.title} className="border border-line rounded-panel bg-grad-panel p-4 transition-all duration-300 hover:-translate-y-1 hover:border-green hover:shadow-greenGlow">
                <div className="text-2xl mb-2">{d.icon}</div>
                <h3 className="font-display font-bold text-sm mb-1 uppercase tracking-wide">{d.title}</h3>
                <p className="text-xs text-muted">{d.desc}</p>
              </div>
            ))}
          </div>
        </Reveal>

        <section>
          <FilterTabs filter={filter} onFilter={setFilter} sort={sort} onSort={setSort} search={search} onSearch={setSearch} />

          {isLoading && <p className="text-muted">Loading launches…</p>}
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
            <div ref={parentRef} className="h-[75vh] overflow-auto">
              <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const rowStart = virtualRow.index * columns;
                  const rowItems = filtered.slice(rowStart, rowStart + columns);
                  return (
                    <div
                      key={virtualRow.index}
                      className={`grid gap-3 pb-3 ${columns === 2 ? "grid-cols-2" : "grid-cols-1"}`}
                      style={{ position: "absolute", top: 0, left: 0, width: "100%", height: virtualRow.size, transform: `translateY(${virtualRow.start}px)` }}
                    >
                      {rowItems.map((launch) => (
                        <TokenCard key={launch.id} chain={chainConfig} launch={launch} />
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
        </div>

        {/* How it works */}
        <section className="border-t border-line bg-bg-2 py-16 md:py-20">
          <div className="max-w-6xl mx-auto px-4">
            <Reveal>
              <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-green mb-2">The exchange</div>
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95]">
                Take from the rigged game.<br />Hand it to the <span className="text-green">builders</span>.
              </h2>
            </Reveal>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 mt-10 items-center">
              <Reveal delayMs={100} className="grid gap-3">
                {HOW_STEPS.map((s) => (
                  <div
                    key={s.n}
                    className="grid grid-cols-[48px_1fr] gap-4 p-5 border border-line rounded-panel bg-grad-panel transition-all duration-200 hover:border-green hover:translate-x-1"
                  >
                    <div className="font-display font-black text-2xl text-green grid place-items-center border border-line rounded-xl bg-bg/70">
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
                    src="/hx-art/exchange2.jpg"
                    alt="A green Robin Hood cap and a black cap exchanged over a neon-green loop"
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                </div>
              </Reveal>
            </div>
          </div>
        </section>

        <FeeSplitBand chain={chainConfig} />

        {/* Rewards teaser */}
        <section className="relative isolate overflow-hidden border-t border-line">
          <div
            className="absolute inset-0 -z-20 bg-cover bg-center opacity-30"
            style={{ backgroundImage: "url('/hx-art/rewards.jpg')" }}
            aria-hidden="true"
          />
          <div
            className="absolute inset-0 -z-10"
            style={{ background: "linear-gradient(180deg, #04060A, rgba(4,6,10,.82) 40%, #04060A)" }}
            aria-hidden="true"
          />
          <div className="max-w-6xl mx-auto px-4 py-20 md:py-24">
            <Reveal className="max-w-2xl">
              <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-gold mb-2">🎁 The Robinhood vibe</div>
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95] mb-4">
                Hold coins.<br /><span className="text-gold">Get paid.</span>
              </h2>
              <p className="text-muted mb-6">
                Every launch spins up its own staking pool. Half of every trading fee funds it directly — stake your bag, and your
                share of the pool compounds as the token trades. No lockup to start, no middleman skimming the top.
              </p>
              <Button href={featureHref("stake", chainConfig.slug, subdomain)} variant="gold">Stake and earn →</Button>
            </Reveal>
          </div>
        </section>

        {/* Final CTA */}
        <section className="relative isolate overflow-hidden border-t border-line text-center">
          <div
            className="absolute inset-0 -z-10 bg-cover bg-center opacity-20"
            style={{ backgroundImage: "url('/hx-art/hero-forest-alt.jpg')" }}
            aria-hidden="true"
          />
          <div className="relative max-w-6xl mx-auto px-4 py-20 md:py-24">
            <Reveal className="max-w-xl mx-auto">
              <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-green mb-2">Your turn</div>
              <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95] mb-4">
                Put your hood up.
              </h2>
              <p className="text-muted mb-6">Gas-only launch. Locked liquidity. Fees that come home.</p>
              <div className="flex gap-3 justify-center flex-wrap">
                <Button href={featureHref("create", chainConfig.slug, subdomain)} variant="green">Launch a token →</Button>
                <Button href={featureHref("swap", chainConfig.slug, subdomain)} variant="ghost">Swap tokens</Button>
              </div>
            </Reveal>
          </div>
        </section>
      </main>
    </PageChrome>
  );
}
