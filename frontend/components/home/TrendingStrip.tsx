"use client";
// The trending top 10 as one horizontal strip of ranked chips (as on Pons). Scrolls sideways on narrow screens.
import Image from "next/image";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { topTrending } from "@/lib/home/spotlight";
import { RollingNumber } from "./RollingNumber";

export function TrendingStrip({ chain, launches }: { chain: ChainUiConfig; launches: EnrichedLaunch[] }) {
  const subdomain = useSubdomain();
  const top = topTrending(launches);
  if (top.length === 0) return null;
  return (
    <section className="max-w-6xl mx-auto px-4 pb-6">
      <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">Trending</div>
      <div className="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4 snap-x">
        {top.map((l, i) => {
          const up = l.change24h != null && l.change24h >= 0;
          const logo = l.launch_metadata?.logo_url;
          return (
            <a
              key={l.id}
              href={tokenHref(chain.slug, l.token_address, subdomain)}
              className="snap-start shrink-0 flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-full border border-line bg-grad-panel hover:border-silver transition-colors"
            >
              <span className="font-display font-black text-sm text-muted w-4 text-right">{i + 1}</span>
              <span className="w-6 h-6 rounded-full overflow-hidden bg-bg-2 grid place-items-center">
                {logo ? <Image src={logo} alt={l.symbol} width={24} height={24} className="object-cover w-full h-full" /> : <span className="text-[9px] font-black text-ignite">{l.symbol.slice(0, 2)}</span>}
              </span>
              <span className="font-bold text-sm">{l.symbol}</span>
              <span className="font-mono text-xs text-ignite"><RollingNumber value={l.marketCapUsd != null ? formatCompactUsd(l.marketCapUsd) : "—"} /></span>
              <span className={`text-[11px] font-bold ${l.change24h == null ? "text-muted" : up ? "text-green" : "text-down"}`}>
                {l.change24h == null ? "—" : `${up ? "+" : "−"}${Math.abs(l.change24h).toFixed(1)}%`}
              </span>
            </a>
          );
        })}
      </div>
    </section>
  );
}
