"use client";
// The trending top 20 as one horizontal strip of ranked chips (as on Pons), scrolling by on a continuous loop like the
// ticker. Hover or keyboard focus pauses it. Under prefers-reduced-motion it is a plain strip you swipe sideways.
import Image from "next/image";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { topTrending } from "@/lib/home/spotlight";
import { RollingNumber } from "./RollingNumber";

const TOP_N = 20;
// The loop needs each half wider than the screen; a short list is repeated until it has at least this many chips.
const MIN_CHIPS_PER_HALF = 12;

function Chip({ chain, launch: l, rank, subdomain, copy }: { chain: ChainUiConfig; launch: EnrichedLaunch; rank: number; subdomain: string; copy: boolean }) {
  const up = l.change24h != null && l.change24h >= 0;
  const logo = l.launch_metadata?.logo_url;
  return (
    <a
      href={tokenHref(chain.slug, l.token_address, subdomain)}
      // The repeated copies exist only to make the loop seamless: hidden from screen readers and the tab order.
      aria-hidden={copy || undefined}
      tabIndex={copy ? -1 : undefined}
      className={`shrink-0 mr-2 ${copy ? "motion-reduce:hidden" : ""} flex items-center gap-2 pl-2 pr-3 py-1.5 rounded-full border border-line bg-grad-panel hover:border-silver transition-colors`}
    >
      <span className="font-display font-black text-sm text-muted w-5 text-right">{rank}</span>
      <span className="w-6 h-6 rounded-full overflow-hidden bg-bg-2 grid place-items-center">
        {logo ? <Image src={logo} alt={copy ? "" : l.symbol} width={24} height={24} className="object-cover w-full h-full" /> : <span className="text-[9px] font-black text-ignite">{l.symbol.slice(0, 2)}</span>}
      </span>
      <span className="font-bold text-sm">{l.symbol}</span>
      <span className="font-mono text-xs text-ignite"><RollingNumber value={l.marketCapUsd != null ? formatCompactUsd(l.marketCapUsd) : "—"} /></span>
      <span className={`text-[11px] font-bold ${l.change24h == null ? "text-muted" : up ? "text-green" : "text-down"}`}>
        {l.change24h == null ? "—" : `${up ? "+" : "−"}${Math.abs(l.change24h).toFixed(1)}%`}
      </span>
    </a>
  );
}

export function TrendingStrip({ chain, launches }: { chain: ChainUiConfig; launches: EnrichedLaunch[] }) {
  const subdomain = useSubdomain();
  const top = topTrending(launches, TOP_N);
  if (top.length === 0) return null;
  const repeats = Math.max(1, Math.ceil(MIN_CHIPS_PER_HALF / top.length));
  // One half of the loop: the ranked list, repeated for a short list. The animation slides by exactly one half.
  const half = Array.from({ length: repeats }, (_, r) => top.map((l, i) => ({ l, rank: i + 1, copy: r > 0 }))).flat();
  return (
    <section className="max-w-6xl mx-auto px-4 pb-6">
      <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">Trending</div>
      <div className="relative overflow-hidden motion-reduce:overflow-x-auto pb-2 [mask-image:linear-gradient(to_right,transparent,black_4%,black_96%,transparent)] motion-reduce:[mask-image:none]">
        {/* Spacing is a right margin on each chip, not flex gap, so both halves are exactly the same width and the -50%
            slide lands precisely on the copy. */}
        <div className="flex w-max animate-trending hover:[animation-play-state:paused] focus-within:[animation-play-state:paused] motion-reduce:animate-none">
          {half.map(({ l, rank, copy }, i) => (
            <Chip key={`a-${i}`} chain={chain} launch={l} rank={rank} subdomain={subdomain} copy={copy} />
          ))}
          {/* Second half: an exact copy, so the slide back to the start is invisible. Copies are not shown without
              motion. */}
          {half.map(({ l, rank }, i) => (
            <Chip key={`b-${i}`} chain={chain} launch={l} rank={rank} subdomain={subdomain} copy />
          ))}
        </div>
      </div>
    </section>
  );
}
