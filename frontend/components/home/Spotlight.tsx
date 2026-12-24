"use client";
// One featured coin with tabs Hot / Largest / Newest / Near graduation, as on letscash: its key figures, where its
// fees go, its creator tax and whether a whitelist was used.
import Image from "next/image";
import { useState } from "react";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd, withProtocol } from "@/lib/format";
import { FEE, bpsToPercent } from "@/lib/home/feeRouting";
import { feeModePill, launchFeeMode } from "@/lib/feeModePill";
import { pickSpotlight, type SpotlightKind } from "@/lib/home/spotlight";
import { pairOf } from "@/lib/home/filterLaunches";
import { Button } from "@/components/ui/Button";

const TABS: { kind: SpotlightKind; label: string }[] = [
  { kind: "hot", label: "Hot" },
  { kind: "largest", label: "Largest" },
  { kind: "newest", label: "Newest" },
  { kind: "graduation", label: "Near graduation" },
];

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono font-bold text-cream">{value}</div>
      <div className="text-[10px] uppercase tracking-wide text-muted font-bold">{label}</div>
    </div>
  );
}

export function Spotlight({ chain, launches, whitelistCounts, ethUsd }: {
  chain: ChainUiConfig; launches: EnrichedLaunch[]; whitelistCounts: Map<number, number>; ethUsd: number | undefined;
}) {
  const subdomain = useSubdomain();
  const [kind, setKind] = useState<SpotlightKind>("hot");
  const l = pickSpotlight(launches, kind) ?? pickSpotlight(launches, "largest");
  const usd = (eth: number) => (ethUsd && eth > 0 ? formatCompactUsd(eth * ethUsd) : "—");
  // The featured coin's banner behind the panel, darkened as on the token cards so the figures stay readable.
  const banner = l?.launch_metadata?.banner_url;
  return (
    <div
      className="rounded-panel border border-line bg-grad-panel p-4 flex flex-col min-h-[320px]"
      style={banner ? { backgroundImage: `linear-gradient(rgba(10,13,17,0.78), rgba(10,13,17,0.92)), url(${withProtocol(banner)})`, backgroundSize: "cover", backgroundPosition: "center" } : undefined}
    >
      <div className="flex gap-1.5 flex-wrap mb-4">
        {TABS.map((t) => (
          <button key={t.kind} aria-pressed={kind === t.kind} onClick={() => setKind(t.kind)}
            className={`px-3 py-1 rounded-full text-xs font-bold border transition-colors ${kind === t.kind ? "bg-grad-chrome text-[#06110B] border-transparent" : "border-line text-muted hover:text-cream"}`}>
            {t.label}
          </button>
        ))}
      </div>
      {!l ? (
        <p className="text-muted text-sm m-auto">No coins yet.</p>
      ) : (
        <>
          {/* The coin itself (logo, name, price) opens its page, as a card on the board does. */}
          <a href={tokenHref(chain.slug, l.token_address, subdomain)} className="group flex items-center gap-3 mb-4 rounded-xl -m-1 p-1 hover:bg-white/[0.03] transition-colors">
            <div className="w-16 h-16 rounded-xl overflow-hidden bg-bg-2 border border-line grid place-items-center shrink-0 group-hover:border-silver transition-colors">
              {l.launch_metadata?.logo_url
                ? <Image src={l.launch_metadata.logo_url} alt={l.symbol} width={64} height={64} className="object-cover w-full h-full" />
                : <span className="font-display font-black text-lg text-ignite">{l.symbol.slice(0, 2)}</span>}
            </div>
            <div className="min-w-0">
              <div className="font-bold text-lg truncate group-hover:underline underline-offset-4">{l.name} <span className="text-muted font-mono text-sm">${l.symbol}</span></div>
              <div className="text-xs text-muted">Pair {pairOf(l, chain.nativeCurrencyLabel)}</div>
            </div>
            <div className="ml-auto text-right">
              <div className="font-mono font-black text-xl text-ignite">{l.marketCapUsd != null ? formatCompactUsd(l.marketCapUsd) : "—"}</div>
              <div className={`text-xs font-bold ${l.change24h == null ? "text-muted" : l.change24h >= 0 ? "text-green" : "text-down"}`}>
                {l.change24h == null ? "—" : `${l.change24h >= 0 ? "▲" : "▼"} ${Math.abs(l.change24h).toFixed(1)}%`}
              </div>
            </div>
          </a>
          <div className="grid grid-cols-3 gap-3 mb-4">
            <Stat label="Volume 7d" value={usd(l.totalVolume7dWeth)} />
            <Stat label="Volume all time" value={usd(l.totalVolumeWeth)} />
            <Stat label="Holders" value={l.holderCount.toLocaleString("en-US")} />
          </div>
          <div className="flex gap-2 flex-wrap text-[11px] mb-4">
            {l.version === 2 && <span className="px-2 py-0.5 rounded-full border border-line text-cream" title={`${bpsToPercent(FEE.PLATFORM_BPS)} to the platform, ${bpsToPercent(FEE.BASE_BPS - FEE.PLATFORM_BPS)} to the launch's fee destination`}>LP fee {bpsToPercent(FEE.BASE_BPS)}</span>}
            {(() => { const p = feeModePill(launchFeeMode(l)); return p ? <span className="px-2 py-0.5 rounded-full border border-line text-cream" title={p.title}>Fees go to {p.label.toLowerCase()}</span> : null; })()}
            {(l.creator_tax_bps ?? 0) > 0 && <span className="px-2 py-0.5 rounded-full border border-gold/40 text-gold">Creator tax {((l.creator_tax_bps ?? 0) / 100).toFixed(1)}%</span>}
            {(whitelistCounts.get(l.id) ?? 0) > 0 && <span className="px-2 py-0.5 rounded-full border border-line text-muted">Whitelist used: {whitelistCounts.get(l.id)} wallet{whitelistCounts.get(l.id) === 1 ? "" : "s"}</span>}
          </div>
          <div className="mt-auto"><Button href={tokenHref(chain.slug, l.token_address, subdomain)} variant="green" size="sm">Trade</Button></div>
        </>
      )}
    </div>
  );
}
