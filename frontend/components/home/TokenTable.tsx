"use client";
// The board as a table. Columns sort client-side; the narrow layout keeps token, market cap, 24h and fees, and the
// table scrolls sideways inside its own box.
import { useState } from "react";
import type { ChainUiConfig } from "@/config/chains";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { formatCompactUsd } from "@/lib/format";
import { feeModePill, launchFeeMode } from "@/lib/feeModePill";
import { pairOf } from "@/lib/home/filterLaunches";

type Col = "token" | "pair" | "mc" | "change" | "volume" | "holders" | "fees" | "tax" | "age" | "bonding";
const COLS: { key: Col; label: string; narrow?: boolean }[] = [
  { key: "token", label: "Token", narrow: true }, { key: "pair", label: "Pair" }, { key: "mc", label: "Market cap", narrow: true },
  { key: "change", label: "24h", narrow: true }, { key: "volume", label: "Volume 7d" }, { key: "holders", label: "Holders" },
  { key: "fees", label: "Fees go to", narrow: true }, { key: "tax", label: "Tax" }, { key: "age", label: "Age" }, { key: "bonding", label: "Bonding" },
];

function value(l: EnrichedLaunch, c: Col, native: string): number | string {
  switch (c) {
    case "token": return l.symbol.toLowerCase();
    case "pair": return pairOf(l, native);
    case "mc": return l.marketCapUsd ?? -1;
    case "change": return l.change24h ?? -Infinity;
    case "volume": return l.totalVolume7dWeth;
    case "holders": return l.holderCount;
    case "fees": return launchFeeMode(l) ?? "";
    case "tax": return l.creator_tax_bps ?? 0;
    case "age": return Date.parse(l.timestamp);
    case "bonding": return l.bondingPct;
  }
}

function ageText(iso: string): string {
  const h = (Date.now() - Date.parse(iso)) / 3600_000;
  return h < 24 ? `${Math.max(1, Math.floor(h))}h` : `${Math.floor(h / 24)}d`;
}

/** `launches` is the whole filtered list: it is sorted in full, then the first `limit` rows are shown. */
export function TokenTable({ chain, launches, limit, ethUsd }: { chain: ChainUiConfig; launches: EnrichedLaunch[]; limit: number; ethUsd: number | undefined }) {
  const subdomain = useSubdomain();
  const [sort, setSort] = useState<{ col: Col; desc: boolean } | null>(null);
  const sorted = sort
    ? [...launches].sort((a, b) => {
        const va = value(a, sort.col, chain.nativeCurrencyLabel), vb = value(b, sort.col, chain.nativeCurrencyLabel);
        const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
        return sort.desc ? -cmp : cmp;
      })
    : launches;
  const rows = sorted.slice(0, limit);
  const th = (c: (typeof COLS)[number]) => (
    <th key={c.key} className={`${c.narrow ? "" : "hidden md:table-cell"} px-3 py-2 text-left font-bold uppercase tracking-wide text-[10px] text-muted cursor-pointer select-none`}
      onClick={() => setSort((s) => ({ col: c.key, desc: s?.col === c.key ? !s.desc : true }))}>
      {c.label}{sort?.col === c.key ? (sort.desc ? " ▼" : " ▲") : ""}
    </th>
  );
  return (
    <div className="overflow-x-auto rounded-panel border border-line bg-grad-panel">
      <table className="w-full text-sm">
        <thead className="border-b border-line"><tr>{COLS.map(th)}</tr></thead>
        <tbody>
          {rows.map((l) => {
            const fee = feeModePill(launchFeeMode(l));
            const up = l.change24h != null && l.change24h >= 0;
            return (
              <tr key={l.id} className="border-b border-line/60 hover:bg-white/[0.03]">
                <td className="px-3 py-2"><a href={tokenHref(chain.slug, l.token_address, subdomain)} className="font-bold hover:underline">{l.name} <span className="text-muted font-mono text-xs">${l.symbol}</span></a></td>
                <td className="hidden md:table-cell px-3 py-2">{pairOf(l, chain.nativeCurrencyLabel)}</td>
                <td className="px-3 py-2 font-mono text-ignite">{l.marketCapUsd != null ? formatCompactUsd(l.marketCapUsd) : "—"}</td>
                <td className={`px-3 py-2 font-bold ${l.change24h == null ? "text-muted" : up ? "text-green" : "text-down"}`}>{l.change24h == null ? "—" : `${up ? "+" : "−"}${Math.abs(l.change24h).toFixed(1)}%`}</td>
                <td className="hidden md:table-cell px-3 py-2 font-mono">{ethUsd && l.totalVolume7dWeth > 0 ? formatCompactUsd(l.totalVolume7dWeth * ethUsd) : "—"}</td>
                <td className="hidden md:table-cell px-3 py-2">{l.holderCount.toLocaleString("en-US")}</td>
                <td className="px-3 py-2">{fee ? fee.label : "—"}</td>
                <td className="hidden md:table-cell px-3 py-2">{(l.creator_tax_bps ?? 0) > 0 ? `${((l.creator_tax_bps ?? 0) / 100).toFixed(1)}%` : "—"}</td>
                <td className="hidden md:table-cell px-3 py-2 text-muted">{ageText(l.timestamp)}</td>
                <td className="hidden md:table-cell px-3 py-2">{l.status === "graduated" ? "Graduated" : `${Math.round(l.bondingPct)}%`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
