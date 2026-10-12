// TopHoldersMini.tsx
"use client";
import { useTokenHolders } from "@/hooks/useTokenHolders";
import { useHoldersWithOwn } from "@/hooks/useOwnActivity";
import { Skeleton } from "@/components/ui/Skeleton";

function shortenAddress(a: string | null | undefined) { return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—"; }

export function TopHoldersMini({
  launchId,
  projectTokenIsToken0,
  tokenAddress,
  chainId,
}: {
  launchId: number | undefined;
  projectTokenIsToken0: boolean;
  // The connected wallet's balance on this token, read after its own trade, stands in until the indexer has it.
  tokenAddress?: string;
  // The page's chain: own-activity entries are kept per chain.
  chainId?: number;
}) {
  const { data: indexedHolders, isLoading } = useTokenHolders(launchId, projectTokenIsToken0, 5);
  const holders = useHoldersWithOwn(indexedHolders, chainId, tokenAddress, 5);
  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4">
      <h3 className="text-sm font-bold text-muted mb-3">Top Holders</h3>
      {isLoading && (
        <div className="space-y-2.5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex justify-between">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-8" />
            </div>
          ))}
        </div>
      )}
      {!isLoading && (!holders || holders.length === 0) && <p className="text-muted text-xs">No holders yet.</p>}
      <div className="space-y-2">
        {holders?.map((h, i) => (
          <div key={h.address} className="flex justify-between text-xs">
            <span className="text-muted">{i + 1}. {shortenAddress(h.address)}</span>
            <span className="text-ignite-lite">{h.percentage.toFixed(2)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}
