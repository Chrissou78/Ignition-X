// HoldersList.tsx
"use client";
import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, ArrowUp, ArrowDown } from "lucide-react";
import { useTokenHolders } from "@/hooks/useTokenHolders";
import { useHoldersWithOwn } from "@/hooks/useOwnActivity";
import { ChainUiConfig } from "@/config/chains";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { CopyIconButton } from "@/components/CopyableAddress";

function shortenAddress(addr: string | null | undefined) {
  return addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "—";
}

// The full tab, not the sidebar's top-5 TopHoldersMini — worth a much
// deeper list. get_token_holders() has no offset/pagination of its own, so
// this fetches HOLDER_FETCH_LIMIT in one shot and pages through it client-side.
const HOLDER_FETCH_LIMIT = 1000;
const PAGE_SIZE = 50;

type SortKey = "address" | "amount" | "percentage";
type SortDir = "asc" | "desc";

function SortableHeader({
  label, sortKey, active, dir, onClick,
}: {
  label: string;
  sortKey: SortKey;
  active: boolean;
  dir: SortDir;
  onClick: (key: SortKey) => void;
}) {
  return (
    <th className="px-4 py-3 font-medium">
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

export function HoldersList({
  chain,
  launchId,
  projectTokenIsToken0,
  tokenAddress,
}: {
  chain: ChainUiConfig;
  launchId: number | undefined;
  projectTokenIsToken0: boolean;
  // The connected wallet's balance on this token, read after its own trade, stands in until the indexer has it.
  tokenAddress?: string;
}) {
  const { data: indexedHolders, isLoading } = useTokenHolders(launchId, projectTokenIsToken0, HOLDER_FETCH_LIMIT);
  const holders = useHoldersWithOwn(indexedHolders, chain.chainId, tokenAddress, HOLDER_FETCH_LIMIT);
  const [walletFilter, setWalletFilter] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("percentage");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [page, setPage] = useState(0);

  const handleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  useEffect(() => {
    setPage(0);
  }, [launchId, walletFilter]);

  // Every hook must run on every render — the early returns below (loading/
  // empty states) come AFTER this, not before, so this can't turn into the
  // "rendered fewer hooks than expected" crash a conditional useMemo would.
  const walletNeedle = walletFilter.trim().toLowerCase();
  const sortedHolders = useMemo(() => {
    const source = holders ?? [];
    const filtered = walletNeedle ? source.filter((h) => h.address.toLowerCase().includes(walletNeedle)) : source;
    const copy = [...filtered];
    copy.sort((a, b) => {
      const av: string | number = sortKey === "address" ? a.address.toLowerCase() : a[sortKey];
      const bv: string | number = sortKey === "address" ? b.address.toLowerCase() : b[sortKey];
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [holders, walletNeedle, sortKey, sortDir]);

  if (isLoading) return <SkeletonRows rows={5} />;
  if (!holders || holders.length === 0) return <p className="text-muted text-sm">No holders yet.</p>;

  const filteredHolders = sortedHolders;

  const pageCount = Math.max(1, Math.ceil(sortedHolders.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleHolders = sortedHolders.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs text-muted">{filteredHolders.length.toLocaleString()} holder{filteredHolders.length === 1 ? "" : "s"}</span>
        <input
          type="text"
          value={walletFilter}
          onChange={(e) => setWalletFilter(e.target.value)}
          placeholder="Filter by wallet…"
          className="text-xs bg-transparent border border-line rounded-md px-2 py-1 outline-none focus:border-silver transition-colors w-36"
        />
      </div>
    <div className="border border-line rounded-panel bg-grad-panel overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted border-b border-line">
            <th className="px-4 py-3 font-medium">#</th>
            <SortableHeader label="Holder" sortKey="address" active={sortKey === "address"} dir={sortDir} onClick={handleSort} />
            <SortableHeader label="Amount" sortKey="amount" active={sortKey === "amount"} dir={sortDir} onClick={handleSort} />
            <SortableHeader label="% Supply" sortKey="percentage" active={sortKey === "percentage"} dir={sortDir} onClick={handleSort} />
          </tr>
        </thead>
        <tbody>
          {visibleHolders.length === 0 ? (
            <tr><td colSpan={4} className="px-4 py-4 text-center text-muted text-sm">No holders match this wallet.</td></tr>
          ) : visibleHolders.map((h, i) => (
            <tr key={h.address} className="border-b border-line/50 last:border-0">
              <td className="px-4 py-3 text-muted">{currentPage * PAGE_SIZE + i + 1}</td>
              <td className="px-4 py-3 font-mono text-xs">
                <span className="inline-flex items-center gap-1.5">
                  <a
                    href={`${chain.explorerUrl}/address/${h.address}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-chrome inline-flex items-center gap-1"
                  >
                    {shortenAddress(h.address)}
                    <ExternalLink size={11} />
                  </a>
                  <CopyIconButton value={h.address} title="Copy wallet address" />
                </span>
              </td>
              <td className="px-4 py-3 font-mono text-xs text-cream">
                {h.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })}
              </td>
              <td className="px-4 py-3 text-ignite-lite">{h.percentage.toFixed(2)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

      {pageCount > 1 && (
        <div className="flex items-center justify-between mt-3 text-xs text-muted">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={currentPage === 0}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line hover:border-silver hover:text-chrome disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted transition-colors"
          >
            <ChevronLeft size={13} /> Prev
          </button>
          <span>
            Page {currentPage + 1} of {pageCount} · {filteredHolders.length.toLocaleString()} holders
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            disabled={currentPage === pageCount - 1}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line hover:border-silver hover:text-chrome disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted transition-colors"
          >
            Next <ChevronRight size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
