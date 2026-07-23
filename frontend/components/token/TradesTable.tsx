// components/token/TradesTable.tsx
"use client";

import { ExternalLink } from "lucide-react";
import { useTradesHistory } from "@/hooks/useTradesHistory";
import { ChainUiConfig } from "@/config/chains";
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

  if (isLoading) return <SkeletonRows rows={5} />;
  if (!trades || trades.length === 0) return <p className="text-muted text-sm">No activity yet.</p>;

  return (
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
        {trades.map((t, i) => (
          <tr key={i} className="border-b border-line/50">
            <td className={`py-2 font-bold capitalize ${TYPE_STYLE[t.type]}`}>
              {t.type}
              {t.type === "burn" && t.source === "auto_claim" && (
                <span className="ml-1 text-[10px] text-muted font-normal">(auto)</span>
              )}
            </td>
            <td className="py-2 font-mono text-muted">{shortAddr(t.wallet)}</td>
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
  );
}
