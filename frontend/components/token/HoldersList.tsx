// HoldersList.tsx
"use client";
import { useTokenHolders } from "@/hooks/useTokenHolders";
import { ChainUiConfig } from "@/config/chains";
import { SkeletonRows } from "@/components/ui/Skeleton";

function shortenAddress(addr: string | null | undefined) {
  return addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "—";
}

export function HoldersList({
  chain,
  launchId,
  projectTokenIsToken0,
}: {
  chain: ChainUiConfig;
  launchId: number | undefined;
  projectTokenIsToken0: boolean;
}) {
  const { data: holders, isLoading } = useTokenHolders(launchId, projectTokenIsToken0, 20);

  if (isLoading) return <SkeletonRows rows={5} />;
  if (!holders || holders.length === 0) return <p className="text-muted text-sm">No holders yet.</p>;

  return (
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
          {holders.map((h, i) => (
            <tr key={h.address} className="border-b border-line/50 last:border-0">
              <td className="px-4 py-3 text-muted">{i + 1}</td>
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
  );
}
