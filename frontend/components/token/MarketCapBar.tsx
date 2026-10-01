import { GraduationCap } from "lucide-react";
import { bondingPercent, tokensRemainingToGraduation } from "@/lib/launchConstants";

export function MarketCapBar({
  marketCapUsd,
  ethCollected,
  symbol,
  graduated,
}: {
  marketCapUsd: number | null;
  ethCollected: number | null;
  symbol: string;
  // Sticky, indexer-tracked (see migrations/2026-08-08-sticky-graduation.sql)
  // — once true, this bar permanently switches to the post-graduation
  // display below and never reverts, even if ethCollected (the pool's live,
  // reversible WETH balance) later drops back under the graduation
  // threshold from net sells. That reversal was the actual bug this fixes.
  graduated: boolean;
}) {
  const pct = graduated ? 100 : ethCollected !== null ? bondingPercent(ethCollected) : 0;
  const tokensRemaining = !graduated && ethCollected !== null ? tokensRemainingToGraduation(ethCollected) : 0;

  // Once graduated, the bonding curve is done — permanently — so there's
  // nothing left to track a percentage toward. Show live trading info
  // instead of a "100%, locked" bar that just invites the question "why is
  // this still here."
  if (graduated) {
    return (
      <div className="mb-6 rounded-panel border border-line bg-grad-panel p-4">
        <div className="mb-3 inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-silver bg-white/[0.04] border border-silver/25 rounded-full px-3 py-1">
          <GraduationCap size={13} /> Graduated
        </div>
        <div className="flex justify-between items-center text-sm mb-1">
          <span className="text-muted">Market Cap</span>
          <span className="font-mono text-lg font-bold text-gold-lite">
            {marketCapUsd ? `$${marketCapUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}` : "—"}
          </span>
        </div>
        <div className="flex justify-between text-xs text-muted mt-2">
          <span>${symbol} is trading live on a locked Uniswap V3 pool.</span>
          {ethCollected !== null && <span className="shrink-0 ml-3">{ethCollected.toFixed(4)} ETH in pool</span>}
        </div>
      </div>
    );
  }

  return (
    <div className="mb-6 rounded-panel border border-gold/28 bg-grad-panel p-4">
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
        <span>When the curve fills, liquidity migrates to a locked Uniswap V3 pool and ${symbol} hits the open market.</span>
        {ethCollected !== null && <span className="shrink-0 ml-3">{ethCollected.toFixed(4)} ETH in pool</span>}
      </div>
      {tokensRemaining > 0 && (
        <div className="text-xs text-muted mt-1 text-right">
          {tokensRemaining.toLocaleString(undefined, { maximumFractionDigits: 0 })} {symbol} left to sell before graduation
        </div>
      )}
    </div>
  );
}
