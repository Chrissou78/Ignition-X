// HoldersList.tsx
"use client";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTokenHolders } from "@/hooks/useTokenHolders";
import { ChainUiConfig } from "@/config/chains";
import { SkeletonRows } from "@/components/ui/Skeleton";

function shortenAddress(addr: string | null | undefined) {
  return addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "—";
}

// The full tab, not the sidebar's top-5 TopHoldersMini — worth a much
// deeper list. get_token_holders() has no offset/pagination of its own, so
// this fetches HOLDER_FETCH_LIMIT in one shot and pages through it client-side.
const HOLDER_FETCH_LIMIT = 1000;
const PAGE_SIZE = 50;

export function HoldersList({
  chain,
  launchId,
  projectTokenIsToken0,
}: {
  chain: ChainUiConfig;
  launchId: number | undefined;
  projectTokenIsToken0: boolean;
}) {
  const { data: holders, isLoading } = useTokenHolders(launchId, projectTokenIsToken0, HOLDER_FETCH_LIMIT);
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [launchId]);

  if (isLoading) return <SkeletonRows rows={5} />;
  if (!holders || holders.length === 0) return <p className="text-muted text-sm">No holders yet.</p>;

  const pageCount = Math.max(1, Math.ceil(holders.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleHolders = holders.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);

  return (
    <div>
    <div className="border border-line rounded-panel bg-grad-panel overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted border-b border-line">
            <th className="px-4 py-3 font-medium">#</th>
            <th className="px-4 py-3 font-medium">Holder</th>
            <th className="px-4 py-3 font-medium">% Supply</th>
          </tr>
        </thead>
        <tbody>
          {visibleHolders.map((h, i) => (
            <tr key={h.address} className="border-b border-line/50 last:border-0">
              <td className="px-4 py-3 text-muted">{currentPage * PAGE_SIZE + i + 1}</td>
              <td className="px-4 py-3 font-mono text-xs">
                <a href={`${chain.explorerUrl}/address/${h.address}`} target="_blank" rel="noopener noreferrer" className="hover:text-green">
                  {shortenAddress(h.address)}
                </a>
              </td>
              <td className="px-4 py-3 text-green-lite">{h.percentage.toFixed(2)}%</td>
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
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line hover:border-green hover:text-green disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted transition-colors"
          >
            <ChevronLeft size={13} /> Prev
          </button>
          <span>
            Page {currentPage + 1} of {pageCount} · {holders.length.toLocaleString()} holders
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
