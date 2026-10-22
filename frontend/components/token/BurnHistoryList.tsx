"use client";
import { Flame } from "lucide-react";
import { useBurnHistory } from "@/hooks/useBurnHistory";
import { ChainUiConfig } from "@/config/chains";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { CopyIconButton } from "@/components/CopyableAddress";

function shortenAddress(a: string | null | undefined) { return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—"; }

export function BurnHistoryList({ chain, launchId }: { chain: ChainUiConfig; launchId: number | undefined }) {
  const { data: burns, isLoading } = useBurnHistory(chain, launchId);
  if (isLoading) return <SkeletonRows rows={3} />;
  if (!burns || burns.length === 0) return <p className="text-muted text-sm">No burns yet.</p>;

  return (
    <div className="border border-line rounded-panel bg-grad-panel overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted border-b border-line">
            <th className="px-4 py-3 font-medium">Burned by</th>
            <th className="px-4 py-3 font-medium">Amount</th>
            <th className="px-4 py-3 font-medium">Time</th>
            <th className="px-4 py-3 font-medium">Tx</th>
          </tr>
        </thead>
        <tbody>
          {burns.map((b, i) => (
            <tr key={i} className="border-b border-line/50 last:border-0">
              <td className="px-4 py-3 font-mono text-xs text-muted">
                <span className="inline-flex items-center gap-1.5">
                  {shortenAddress(b.burner)}
                  {b.burner && <CopyIconButton value={b.burner} title="Copy wallet address" />}
                </span>
              </td>
              <td className="px-4 py-3 text-burn font-bold">
                <span className="inline-flex items-center gap-1">
                  <Flame size={14} /> {b.amount.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                </span>
              </td>
              <td className="px-4 py-3 text-muted">{new Date(b.timestamp).toLocaleString()}</td>
              <td className="px-4 py-3">
                <a href={`${chain.explorerUrl}/tx/${b.txHash}`} target="_blank" rel="noopener noreferrer" className="text-silver hover:text-chrome font-mono text-xs">
                  {b.txHash.slice(0, 10)}…
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
