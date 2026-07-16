import { bondingPercent } from "@/lib/launchConstants";

export function MarketCapBar({
  marketCapUsd,
  tick,
  projectTokenIsToken0,
  ethCollected,
}: {
  marketCapUsd: number | null;
  tick: number | null;
  projectTokenIsToken0: boolean;
  ethCollected: number | null;
}) {
  const pct = tick !== null ? bondingPercent(tick, projectTokenIsToken0) : 0;

  return (
    <div className="mb-6">
      <div className="flex justify-between text-sm mb-1">
        <span className="text-muted">Market Cap</span>
        <span className="font-mono text-gold-lite">
          {marketCapUsd ? `$${marketCapUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}` : "—"}
        </span>
      </div>
      <div className="h-2 rounded-full bg-bg/70 border border-line overflow-hidden">
        <div className="h-full bg-grad-gold transition-[width] duration-700 ease-out" style={{ width: `${pct}%` }} />
      </div>
      <div className="flex justify-between text-xs text-muted mt-1">
        <span>{pct.toFixed(1)}% bonded</span>
        {ethCollected !== null && <span>{ethCollected.toFixed(4)} ETH in pool</span>}
      </div>
    </div>
  );
}
