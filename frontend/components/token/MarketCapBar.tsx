import { GraduationCap } from "lucide-react";
import { bondingPercent, GRADUATION_ETH_THRESHOLD } from "@/lib/launchConstants";

export function MarketCapBar({
  marketCapUsd,
  tick,
  projectTokenIsToken0,
  ethCollected,
  symbol,
}: {
  marketCapUsd: number | null;
  tick: number | null;
  projectTokenIsToken0: boolean;
  ethCollected: number | null;
  symbol: string;
}) {
  const pct = tick !== null ? bondingPercent(tick, projectTokenIsToken0) : 0;
  // ETH actually collected into the pool is the authoritative graduation
  // gate (not bonding-curve tick position) — see launchConstants.ts.
  const graduated = ethCollected !== null && ethCollected >= GRADUATION_ETH_THRESHOLD;

  return (
    <div className="mb-6 rounded-panel border border-gold/28 bg-grad-panel p-4">
      {graduated && (
        <div className="mb-3 inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-green bg-green/10 border border-green/30 rounded-full px-3 py-1">
          <GraduationCap size={13} /> Graduated
        </div>
      )}
      <div className="flex justify-between items-center text-sm mb-1">
        <span className="text-muted">Market Cap</span>
        <span className="font-mono text-lg font-bold text-gold-lite">
          {marketCapUsd ? `$${marketCapUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}` : "—"}
        </span>
      </div>
      <div className="flex justify-between items-center text-sm mb-2">
        <span className="text-muted inline-flex items-center gap-1.5">
          <GraduationCap size={14} /> Bonding curve → graduation
        </span>
        <b className="font-mono text-gold">{pct.toFixed(0)}%</b>
      </div>
      <div className="h-2.5 rounded-full bg-bg/70 border border-line overflow-hidden">
        <div className="h-full bg-grad-gold transition-[width] duration-700 ease-out" style={{ width: `${pct}%` }} />
      </div>
      <div className="flex justify-between text-xs text-muted mt-2">
        <span>
          {graduated
            ? `$${symbol} is trading live on a locked Uniswap V3 pool.`
            : `When the curve fills, liquidity migrates to a locked Uniswap V3 pool and $${symbol} hits the open market.`}
        </span>
        {ethCollected !== null && <span className="shrink-0 ml-3">{ethCollected.toFixed(4)} ETH in pool</span>}
      </div>
    </div>
  );
}
