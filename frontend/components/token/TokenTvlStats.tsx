import { Droplet, Lock, Coins } from "lucide-react";
import { formatCompactUsd, formatNumber } from "@/lib/format";

// Renders nothing at all once both figures resolve to "nothing to show"
// (staking TVL genuinely 0, pool TVL null because this token has no
// tracked pool) — a token with no staking pool yet and no LP shouldn't
// show an empty panel just to say so.
export function TokenTvlStats({
  stakingTvlUsd,
  poolTvlUsd,
  symbol,
  wethInPool,
  tokenInPool,
  nativeLabel = "ETH",
}: {
  stakingTvlUsd: number | null;
  poolTvlUsd: number | null;
  /** Ticker for the token side. Without it the breakdown would read
   *  "1,234,567" with no unit, which is worse than not showing it. */
  symbol?: string;
  wethInPool?: number | null;
  tokenInPool?: number | null;
  nativeLabel?: string;
}) {
  const hasStaking = stakingTvlUsd !== null && stakingTvlUsd > 0;
  const hasPool = poolTvlUsd !== null && poolTvlUsd > 0;
  // Composition is shown on its own terms: the balances come from the pool
  // directly and need no price, so they survive a missing quote that would
  // leave poolTvlUsd null. A young token with no Dexscreener listing still has
  // a real, knowable LP.
  const hasComposition =
    (wethInPool !== null && wethInPool !== undefined && wethInPool > 0) ||
    (tokenInPool !== null && tokenInPool !== undefined && tokenInPool > 0);

  if (!hasStaking && !hasPool && !hasComposition) return null;

  return (
    <div className="mt-4 mb-4 rounded-panel border border-line bg-grad-panel p-4 space-y-2.5">
      {hasStaking && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted inline-flex items-center gap-1.5"><Lock size={14} /> Staking TVL</span>
          <span className="font-mono font-bold text-cream">{formatCompactUsd(stakingTvlUsd!)}</span>
        </div>
      )}

      {hasComposition && (
        <div className="space-y-2 border-t border-line/60 pt-2.5 first:border-0 first:pt-0">
          <div className="text-[10px] uppercase tracking-wide text-muted font-bold">In the liquidity pool</div>
          {wethInPool !== null && wethInPool !== undefined && (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted inline-flex items-center gap-1.5">
                <Droplet size={14} /> {nativeLabel}
              </span>
              <span className="font-mono text-cream">{formatNumber(wethInPool, 4)}</span>
            </div>
          )}
          {tokenInPool !== null && tokenInPool !== undefined && (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted inline-flex items-center gap-1.5">
                <Coins size={14} /> {symbol ?? "Tokens"}
              </span>
              <span className="font-mono text-cream">{formatNumber(tokenInPool, 0)}</span>
            </div>
          )}
        </div>
      )}

      {hasPool && (
        <div className="flex items-center justify-between text-sm border-t border-line/60 pt-2.5">
          <span className="text-muted inline-flex items-center gap-1.5"><Droplet size={14} /> LP value</span>
          <span className="font-mono font-bold text-cream">{formatCompactUsd(poolTvlUsd!)}</span>
        </div>
      )}
    </div>
  );
}
