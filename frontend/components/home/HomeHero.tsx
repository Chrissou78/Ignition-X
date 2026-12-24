"use client";
// The compact hero: headline, pitch, the live networks (each a link to its board), the no-mempool badge, the two calls
// to action and four live counters.
import { ArrowRight, ShieldCheck, Rocket, BarChart3, Users, GraduationCap } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import type { PlatformStats } from "@/hooks/home/usePlatformStats";
import { Button } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";
import { featureHref, homeHref } from "@/lib/routes";
import { liveChains } from "@/lib/chainRegistry";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { RollingNumber } from "./RollingNumber";

export function HomeHero({ chain, stats, ethUsd }: { chain: ChainUiConfig; stats: PlatformStats | null; ethUsd: number | undefined }) {
  const subdomain = useSubdomain();
  const networks = liveChains().filter((c) => !c.isTestnet);
  const volumeUsd = stats && ethUsd ? stats.volumeEth * ethUsd : null;
  const counters = [
    { icon: Rocket, label: "Coins launched", value: stats ? stats.coinsLaunched.toLocaleString("en-US") : "—" },
    { icon: BarChart3, label: "Volume", value: volumeUsd != null ? formatCompactUsd(volumeUsd) : "—" },
    { icon: Users, label: "Traders", value: stats ? stats.traders.toLocaleString("en-US") : "—" },
    { icon: GraduationCap, label: "Graduated", value: stats ? stats.coinsGraduated.toLocaleString("en-US") : "—" },
  ];
  return (
    <section className="pt-10 pb-6 md:pt-12">
      <div className="max-w-6xl mx-auto px-4 grid lg:grid-cols-[1fr_auto] gap-8 items-center">
        <Reveal mode="mount">
          <h1 className="font-display font-black uppercase text-4xl md:text-5xl leading-[0.95] mb-3">
            <span className="text-chrome">Launch. Trade.</span> <span className="text-ignite-metal">HODL.</span>
          </h1>
          <p className="text-cream max-w-xl mb-3">
            Fair launches on {chain.name} with liquidity locked for good, the pair of your choice, and fees that go where you decide.
          </p>
          {/* Every live mainnet, each a link to its own board; the one being viewed is lit. */}
          {networks.length > 1 && (
            <div className="flex items-center gap-2 flex-wrap mb-3">
              <span className="text-[11px] font-bold uppercase tracking-wide text-ignite">Now multichain</span>
              {networks.map((n) => (
                <a
                  key={n.slug}
                  href={homeHref(n.slug, subdomain)}
                  aria-current={n.slug === chain.slug ? "page" : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wide transition-colors ${
                    n.slug === chain.slug ? "border-ignite/60 bg-ignite/[0.1] text-cream" : "border-line text-muted hover:text-cream hover:border-silver"
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={n.logo} alt="" width={14} height={14} className="h-3.5 w-3.5 rounded-full" />
                  {n.name}
                </a>
              ))}
            </div>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-full border border-silver/25 bg-white/[0.04] px-3 py-1 text-[11px] font-bold uppercase tracking-wide text-silver mb-5">
            <ShieldCheck size={13} className="text-green" /> No mempool · first come, first served
          </span>
          <div className="flex gap-3 flex-wrap">
            <Button href={featureHref("create", chain.slug, subdomain)} variant="green">Launch a token <ArrowRight size={16} /></Button>
            <Button href="#how-it-works" variant="ghost">How it works</Button>
          </div>
        </Reveal>
        <Reveal mode="mount" delayMs={120} className="grid grid-cols-2 gap-3 w-full lg:w-[420px]">
          {counters.map((c) => (
            <div key={c.label} className="p-4 rounded-panel border border-line bg-grad-panel">
              <c.icon size={18} className="text-silver mb-1.5" />
              <div className="font-display font-black text-2xl text-chrome leading-none"><RollingNumber value={c.value} /></div>
              <div className="text-[11px] uppercase tracking-wide font-bold text-muted mt-1.5">{c.label}</div>
            </div>
          ))}
        </Reveal>
      </div>
    </section>
  );
}
