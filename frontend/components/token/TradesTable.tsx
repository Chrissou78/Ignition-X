// components/token/TradesTable.tsx
"use client";

import { useEffect, useState } from "react";
import { ExternalLink, ChevronLeft, ChevronRight } from "lucide-react";
import { useTradesHistory } from "@/hooks/useTradesHistory";
import { ChainUiConfig } from "@/config/chains";
import { DUST_TRADE_ETH_THRESHOLD } from "@/lib/launchConstants";
import { SkeletonRows } from "@/components/ui/Skeleton";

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
  const [page, setPage] = useState(0);

  // Toggling the filter (or the underlying trade list itself refreshing)
  // can easily leave `page` pointing past the new, shorter result set —
  // reset back to the first page rather than render an empty page.
  useEffect(() => {
    setPage(0);
  }, [hideMicro, launchId]);

  if (isLoading) return <SkeletonRows rows={5} />;
  if (!trades || trades.length === 0) return <p className="text-muted text-sm">No activity yet.</p>;

  // Burns have no ETH leg (ethAmount === null) — always kept regardless of
  // the toggle, only actual swaps get judged against the dust threshold.
  const filteredTrades = hideMicro
    ? trades.filter((t) => t.ethAmount === null || t.ethAmount >= DUST_TRADE_ETH_THRESHOLD)
    : trades;
  const hiddenCount = trades.length - filteredTrades.length;

  const pageCount = Math.max(1, Math.ceil(filteredTrades.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleTrades = filteredTrades.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs text-muted">
          {filteredTrades.length.toLocaleString()} trade{filteredTrades.length === 1 ? "" : "s"}
        </span>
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
      <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-muted text-xs border-b border-line">
          <th className="py-2">Type</th>
          <th className="py-2">Wallet</th>
          <th className="py-2 text-right">{symbol} Amount</th>
          <th className="py-2 text-right">ETH</th>
          <th className="py-2 text-right">Time</th>
          <th className="py-2 text-right">Tx</th>
        </tr>
      </thead>
      <tbody>
        {visibleTrades.map((t, i) => (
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
                shortAddr(t.wallet)
              )}
            </td>
            <td className="py-2 text-right font-mono">{t.tokenAmount.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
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
