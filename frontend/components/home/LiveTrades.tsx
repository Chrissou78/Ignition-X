"use client";
// The latest trades across all coins with size chips any / $100+ / $1k+. Only coins on the board are shown, which
// leaves out hidden launches and launches still in stealth.
import { useState } from "react";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { meetsSize, type HomeTrade, type TradeSize } from "@/lib/home/recentTrades";

const SIZES: { key: TradeSize; label: string }[] = [{ key: "any", label: "Any" }, { key: "100", label: "$100+" }, { key: "1000", label: "$1k+" }];

function ago(iso: string): string {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// launchesByAddress must be keyed by lowercase token address (rows are matched with t.tokenAddress.toLowerCase()).
export function LiveTrades({ chain, trades, launchesByAddress, ethUsd }: {
  chain: ChainUiConfig; trades: HomeTrade[]; launchesByAddress: Map<string, EnrichedLaunch>; ethUsd: number | undefined;
}) {
  const subdomain = useSubdomain();
  const [size, setSize] = useState<TradeSize>("any");
  const rows = trades.filter((t) => launchesByAddress.has(t.tokenAddress.toLowerCase()) && meetsSize(t, size, ethUsd)).slice(0, 25);
  return (
    <div className="rounded-panel border border-line bg-grad-panel p-4 flex flex-col min-h-[320px]">
      <div className="flex items-center justify-between mb-3">
        <div className="text-[12px] font-bold uppercase tracking-[0.2em] text-steel inline-flex items-center gap-2"><span className="pulse-dot" />Trading now</div>
        <div className="flex gap-1">
          {SIZES.map((s) => (
            <button key={s.key} aria-pressed={size === s.key} onClick={() => setSize(s.key)}
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${size === s.key ? "border-silver text-cream" : "border-line text-muted hover:text-cream"}`}>{s.label}</button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted text-sm m-auto">No trades to show.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line/60 overflow-y-auto max-h-[300px]">
          {rows.map((t) => {
            const l = launchesByAddress.get(t.tokenAddress.toLowerCase());
            return (
              <li key={t.key}>
                <a href={tokenHref(chain.slug, t.tokenAddress, subdomain)} className="grid grid-cols-[1fr_auto_auto_auto] gap-3 items-center py-1.5 text-xs hover:bg-white/[0.03]">
                  <span className="font-bold truncate">{t.symbol}</span>
                  <span className={`font-bold uppercase ${t.side === "buy" ? "text-green" : "text-down"}`}>{t.side}</span>
                  <span className="font-mono text-cream">{t.valueEth != null && ethUsd ? formatCompactUsd(t.valueEth * ethUsd) : "—"}</span>
                  <span className="text-muted w-20 text-right">{l?.marketCapUsd != null ? `${formatCompactUsd(l.marketCapUsd)} cap` : ""} · {ago(t.timestamp)}</span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
