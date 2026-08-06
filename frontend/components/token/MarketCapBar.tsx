import { GraduationCap } from "lucide-react";
import { bondingPercent, tokensRemainingToGraduation, GRADUATION_ETH_THRESHOLD } from "@/lib/launchConstants";

export function MarketCapBar({
  marketCapUsd,
  ethCollected,
  symbol,
}: {
  marketCapUsd: number | null;
  ethCollected: number | null;
  symbol: string;
}) {
  const pct = ethCollected !== null ? bondingPercent(ethCollected) : 0;
  const graduated = ethCollected !== null && ethCollected >= GRADUATION_ETH_THRESHOLD;
  const tokensRemaining = ethCollected !== null && !graduated ? tokensRemainingToGraduation(ethCollected) : 0;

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
      {!graduated && tokensRemaining > 0 && (
        <div className="text-xs text-muted mt-1 text-right">
          {tokensRemaining.toLocaleString(undefined, { maximumFractionDigits: 0 })} {symbol} left to sell before graduation
        </div>
      )}
    </div>
  );
}
