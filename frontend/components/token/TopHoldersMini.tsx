// TopHoldersMini.tsx
"use client";
import { useTokenHolders } from "@/hooks/useTokenHolders";

function shortenAddress(a: string | null | undefined) { return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—"; }

export function TopHoldersMini({
  launchId,
  projectTokenIsToken0,
}: {
  launchId: number | undefined;
  projectTokenIsToken0: boolean;
}) {
  const { data: holders, isLoading } = useTokenHolders(launchId, projectTokenIsToken0, 5);
  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4">
      <h3 className="text-sm font-bold text-muted mb-3">Top Holders</h3>
      {isLoading && <p className="text-muted text-xs">Loading…</p>}
      {!isLoading && (!holders || holders.length === 0) && <p className="text-muted text-xs">No holders yet.</p>}
      <div className="space-y-2">
        {holders?.map((h, i) => (
          <div key={h.address} className="flex justify-between text-xs">
            <span className="text-muted">{i + 1}. {shortenAddress(h.address)}</span>
            <span className="text-green-lite">{h.percentage.toFixed(2)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}
