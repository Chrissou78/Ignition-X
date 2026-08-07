// components/token/TradesTable.tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, ChevronLeft, ChevronRight, ArrowUp, ArrowDown, ListFilter, X } from "lucide-react";
import { useTradesHistory, TradeRow } from "@/hooks/useTradesHistory";
import { ChainUiConfig } from "@/config/chains";
import { DUST_TRADE_ETH_THRESHOLD } from "@/lib/launchConstants";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { CopyIconButton } from "@/components/CopyableAddress";

// Implied per-token price at the moment of this trade — derived from the
// row's own amounts (ethAmount / tokenAmount), not a separate fetch. Burns
// have no ETH leg, so there's no price to show for them.
function tradePriceEth(t: TradeRow): number | null {
  if (t.ethAmount === null || t.tokenAmount === 0) return null;
  return t.ethAmount / t.tokenAmount;
}

const TYPE_STYLE: Record<string, string> = {
  buy: "text-green-lite",
  sell: "text-red-400",
  burn: "text-orange-400",
};

function shortAddr(addr: string | null | undefined) {
  if (!addr) return "—";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

const PAGE_SIZE = 50;

type SortKey = "type" | "wallet" | "tokenAmount" | "price" | "ethAmount" | "timestamp";
type SortDir = "asc" | "desc";

function sortValue(t: TradeRow, key: SortKey): string | number {
  switch (key) {
    case "type": return t.type;
    case "wallet": return t.wallet?.toLowerCase() ?? "";
    case "tokenAmount": return t.tokenAmount;
    case "price": return tradePriceEth(t) ?? -1;
    case "ethAmount": return t.ethAmount ?? -1;
    case "timestamp": return new Date(t.timestamp).getTime();
  }
}

function SortableHeader({
  label, sortKey, active, dir, onClick, align = "left",
}: {
  label: string;
  sortKey: SortKey;
  active: boolean;
  dir: SortDir;
  onClick: (key: SortKey) => void;
  align?: "left" | "right";
}) {
  return (
    <th className={`py-2 ${align === "right" ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => onClick(sortKey)}
        className={`inline-flex items-center gap-1 hover:text-cream transition-colors ${active ? "text-cream" : ""}`}
      >
        {label}
        {active && (dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </button>
    </th>
  );
}

export function TradesTable({
  chain,
  launchId,
  projectTokenIsToken0,
  symbol,
}: {
  chain: ChainUiConfig;
  launchId: number;
  projectTokenIsToken0: boolean;
  symbol: string;
}) {
  const { data: trades, isLoading } = useTradesHistory(launchId, projectTokenIsToken0);
  const [hideMicro, setHideMicro] = useState(true);
  const [walletFilter, setWalletFilter] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("timestamp");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [page, setPage] = useState(0);

  const handleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "timestamp" ? "desc" : "asc");
    }
  };

  // Toggling a filter/sort (or the underlying trade list itself refreshing)
  // can easily leave `page` pointing past the new, shorter result set —
  // reset back to the first page rather than render an empty page.
  useEffect(() => {
    setPage(0);
  }, [hideMicro, walletFilter, launchId]);

  // Every hook must run on every render — the early returns below (loading/
  // empty states) come AFTER this, not before, so this can't turn into the
  // "rendered fewer hooks than expected" crash a conditional useMemo would.
  const walletNeedle = walletFilter.trim().toLowerCase();
  const sortedTrades = useMemo(() => {
    const source = trades ?? [];
    // Burns have no ETH leg (ethAmount === null) — always kept regardless of
    // the toggle, only actual swaps get judged against the dust threshold.
    const dustFiltered = hideMicro
      ? source.filter((t) => t.ethAmount === null || t.ethAmount >= DUST_TRADE_ETH_THRESHOLD)
      : source;
    const filtered = walletNeedle
      ? dustFiltered.filter((t) => t.wallet?.toLowerCase().includes(walletNeedle))
      : dustFiltered;
    const copy = [...filtered];
    copy.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [trades, hideMicro, walletNeedle, sortKey, sortDir]);

  if (isLoading) return <SkeletonRows rows={5} />;
  if (!trades || trades.length === 0) return <p className="text-muted text-sm">No activity yet.</p>;

  const hiddenCount = hideMicro
    ? trades.length - trades.filter((t) => t.ethAmount === null || t.ethAmount >= DUST_TRADE_ETH_THRESHOLD).length
    : 0;

  const pageCount = Math.max(1, Math.ceil(sortedTrades.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleTrades = sortedTrades.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
        <span className="text-xs text-muted">
          {sortedTrades.length.toLocaleString()} trade{sortedTrades.length === 1 ? "" : "s"}
        </span>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative">
            <input
              type="text"
              value={walletFilter}
              onChange={(e) => setWalletFilter(e.target.value)}
              placeholder="Filter by wallet…"
              className="text-xs bg-transparent border border-line rounded-md pl-2 pr-6 py-1 outline-none focus:border-green transition-colors w-36"
            />
            {walletFilter && (
              <button
                type="button"
                onClick={() => setWalletFilter("")}
                title="Clear filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-red-400 transition-colors"
              >
                <X size={12} />
              </button>
            )}
          </div>
          <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideMicro}
              onChange={(e) => setHideMicro(e.target.checked)}
              className="accent-green"
            />
            Hide micro trades{hiddenCount > 0 && ` (${hiddenCount} hidden)`}
          </label>
        </div>
      </div>
      <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-muted text-xs border-b border-line">
          <SortableHeader label="Type" sortKey="type" active={sortKey === "type"} dir={sortDir} onClick={handleSort} />
          <SortableHeader label="Wallet" sortKey="wallet" active={sortKey === "wallet"} dir={sortDir} onClick={handleSort} />
          <SortableHeader label={`${symbol} Amount`} sortKey="tokenAmount" active={sortKey === "tokenAmount"} dir={sortDir} onClick={handleSort} align="right" />
          <SortableHeader label="Price (ETH)" sortKey="price" active={sortKey === "price"} dir={sortDir} onClick={handleSort} align="right" />
          <SortableHeader label="ETH" sortKey="ethAmount" active={sortKey === "ethAmount"} dir={sortDir} onClick={handleSort} align="right" />
          <SortableHeader label="Time" sortKey="timestamp" active={sortKey === "timestamp"} dir={sortDir} onClick={handleSort} align="right" />
          <th className="py-2 text-right">Tx</th>
        </tr>
      </thead>
      <tbody>
        {visibleTrades.length === 0 ? (
          <tr><td colSpan={7} className="py-4 text-center text-muted text-sm">No trades match this wallet.</td></tr>
        ) : visibleTrades.map((t, i) => (
          <tr key={i} className="border-b border-line/50">
            <td className={`py-2 font-bold ${TYPE_STYLE[t.type]}`}>
              {t.type === "burn" && t.source === "auto_claim" ? (
                <span
                  className="inline-flex items-center gap-1"
                  title="Automatic burn from this token's LP trading fees, via FeeLocker's collectAndDistribute — not a holder-initiated burn."
                >
                  Fee Burn
                  <span className="text-[10px] font-normal text-muted border border-line rounded-full px-1.5 py-px normal-case">
                    platform
                  </span>
                </span>
              ) : (
                <span className="capitalize">{t.type}</span>
              )}
            </td>
            <td className="py-2 font-mono text-muted">
              {t.type === "burn" && t.source === "auto_claim" ? (
                <span title={t.wallet}>FeeLocker</span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  {shortAddr(t.wallet)}
                  {t.wallet && <CopyIconButton value={t.wallet} title="Copy wallet address" />}
                  {t.wallet && (
                    <button
                      type="button"
                      onClick={() => setWalletFilter(t.wallet!)}
                      title="Filter trades by this wallet"
                      className={`inline-flex items-center transition-colors ${
                        walletNeedle === t.wallet.toLowerCase() ? "text-green" : "text-muted hover:text-green"
                      }`}
                    >
                      <ListFilter size={11} />
                    </button>
                  )}
                </span>
              )}
            </td>
            <td className="py-2 text-right font-mono">{t.tokenAmount.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
            <td className="py-2 text-right font-mono text-muted">
              {(() => {
                const p = tradePriceEth(t);
                return p !== null ? (p < 0.001 ? p.toExponential(3) : p.toFixed(6)) : "—";
              })()}
            </td>
            <td className="py-2 text-right font-mono text-muted">{t.ethAmount !== null ? t.ethAmount.toFixed(4) : "—"}</td>
            <td className="py-2 text-right text-muted text-xs">{new Date(t.timestamp).toLocaleTimeString()}</td>
            <td className="py-2 text-right">
              <a
                href={`${chain.explorerUrl}/tx/${t.txHash}`}
                target="_blank"
                rel="noreferrer"
                className="text-green text-xs hover:underline inline-flex"
              >
                <ExternalLink size={13} />
              </a>
            </td>
          </tr>
        ))}
      </tbody>
      </table>

      {pageCount > 1 && (
        <div className="flex items-center justify-between mt-3 text-xs text-muted">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={currentPage === 0}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line hover:border-green hover:text-green disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted transition-colors"
          >
            <ChevronLeft size={13} /> Prev
          </button>
          <span>
            Page {currentPage + 1} of {pageCount}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            disabled={currentPage === pageCount - 1}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line hover:border-green hover:text-green disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted transition-colors"
          >
            Next <ChevronRight size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
