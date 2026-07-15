import { TICK_LOWER_BELOW, TICK_UPPER_BELOW, TICK_LOWER_ABOVE, TICK_UPPER_ABOVE } from "@/lib/launchConstants";

export function MarketCapBar({
  marketCapUsd,
  tick,
  projectTokenIsToken0,
}: {
  marketCapUsd: number | null;
  tick: number | null;
  projectTokenIsToken0: boolean;
}) {
  const tickLower = projectTokenIsToken0 ? TICK_LOWER_BELOW : TICK_LOWER_ABOVE;
  const tickUpper = projectTokenIsToken0 ? TICK_UPPER_BELOW : TICK_UPPER_ABOVE;
  const pct = tick !== null ? Math.min(Math.max(((tick - tickLower) / (tickUpper - tickLower)) * 100, 0), 100) : 0;

  return (
    <div className="mb-6">
      <div className="flex justify-between text-sm mb-1">
        <span className="text-muted">Market Cap</span>
        <span className="font-mono text-gold-lite">
          {marketCapUsd ? `$${marketCapUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}` : "—"}
        </span>
      </div>
      <div className="h-2 rounded-full bg-bg/70 border border-line overflow-hidden">
        <div className="h-full bg-grad-gold" style={{ width: `${pct}%` }} />
      </div>
      <div className="text-xs text-muted mt-1">{pct.toFixed(1)}% bonded</div>
    </div>
  );
}
