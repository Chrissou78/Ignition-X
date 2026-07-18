"use client";

import Image from "next/image";
import { ChainUiConfig } from "@/config/chains";
import { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { formatUsd } from "@/lib/format";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function Badge({ launch }: { launch: EnrichedLaunch }) {
  if (launch.status === "graduated") {
    return <span className="absolute top-3 right-3 text-[10px] font-mono uppercase tracking-wide px-2 py-1 rounded-full bg-green-lite/15 text-green-lite border border-green-lite/40">Graduated</span>;
  }
  if (launch.isHot) {
    return <span className="absolute top-3 right-3 text-[10px] font-mono uppercase tracking-wide px-2 py-1 rounded-full bg-red-400/15 text-red-400 border border-red-400/40 animate-pulse">🔥 Hot</span>;
  }
  if (launch.status === "new") {
    return <span className="absolute top-3 right-3 text-[10px] font-mono uppercase tracking-wide px-2 py-1 rounded-full bg-gold/15 text-gold border border-gold/40">New</span>;
  }
  return null;
}

export function TokenCard({ chain, launch }: { chain: ChainUiConfig; launch: EnrichedLaunch }) {
  const subdomain = useSubdomain();
  const logoUrl = launch.launch_metadata?.logo_url;
  const description = launch.launch_metadata?.description;

  return (
    <a
      href={tokenHref(chain.slug, launch.token_address, subdomain)}
      className="group block relative p-4 bg-grad-panel border border-line rounded-panel transition-all duration-300 hover:-translate-y-1 hover:border-gold hover:shadow-goldGlow"
    >
      <Badge launch={launch} />

      <div className="flex gap-4">
        <div className="w-16 h-16 shrink-0 rounded-xl overflow-hidden bg-bg-2 border border-line flex items-center justify-center">
          {logoUrl ? (
            <Image src={logoUrl} alt={launch.symbol} width={64} height={64} className="object-cover w-full h-full" unoptimized />
          ) : (
            <span className="font-display font-black text-lg text-gold">{launch.symbol.slice(0, 2)}</span>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="font-display font-bold text-base truncate">
            {launch.name} <span className="text-gold">${launch.symbol}</span>
          </div>
          <div className="text-[11px] text-muted">by {shortenAddress(launch.creator)} · {timeAgo(launch.timestamp)} ago</div>
          {description && <p className="text-xs text-muted mt-1 line-clamp-2 min-h-[2.2em]">{description}</p>}
        </div>
      </div>

      <div className="flex items-center gap-4 mt-3 text-xs">
        <div>
          <div className="text-[10px] uppercase tracking-wide text-muted/70">MC</div>
          <div className="font-bold text-gold-lite">{launch.marketCapUsd != null ? formatUsd(launch.marketCapUsd) : "…"}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-muted/70">24h</div>
          <div className={`font-bold ${launch.change24h == null ? "text-muted" : launch.change24h >= 0 ? "text-green-lite" : "text-red-400"}`}>
            {launch.change24h == null ? "—" : `${launch.change24h >= 0 ? "+" : ""}${launch.change24h.toFixed(1)}%`}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-muted/70">Trades/24h</div>
          <div className="font-bold text-cream">{launch.swapCount24h}</div>
        </div>
      </div>

      <div className="mt-3">
        <div className="h-1.5 rounded-full bg-bg/70 border border-line overflow-hidden">
          <div className="h-full bg-grad-gold transition-[width] duration-700 ease-out" style={{ width: `${launch.bondingPct}%` }} />
        </div>
        <div className="flex justify-between text-[11px] text-muted mt-1">
          <span>{launch.status === "graduated" ? "Trading live" : "Road to graduation"}</span>
          <b className="text-gold-lite">{launch.bondingPct.toFixed(1)}%</b>
        </div>
      </div>
    </a>
  );
}
