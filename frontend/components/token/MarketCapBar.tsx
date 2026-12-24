import { GraduationCap } from "lucide-react";
import { bondingPercent, tokensRemainingToGraduation, GRADUATION_ETH_THRESHOLD } from "@/lib/launchConstants";

export function MarketCapBar({
  marketCapUsd,
  ethCollected,
  symbol,
  graduated,
  percent,
  venue = "v3",
  poolValueEth,
  graduationEth,
  rangePercent,
  nativeLabel = "ETH",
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
  // A progress figure the caller has already worked out, used instead of the
  // ETH-collected estimate below. An Ignition X V2 launch passes its progress
  // to graduation, the indexer's ETH value collected in the pool over the
  // 4.2 ETH threshold (lib/v2/tokenPage.ts v2GraduationProgress): a V4 pool
  // has no WETH balance of its own to read. Null while unknown.
  percent?: number | null;
  // Which pool the token trades in, for the copy: V1 launches graduate into a
  // locked Uniswap V3 pool, V2 launches live in a locked Uniswap V4 pool from
  // the first block.
  venue?: "v3" | "v4";
  // V2 only: the ETH value collected in the pool (what `percent` measures)
  // and the threshold, shown beside the bar.
  poolValueEth?: number | null;
  graduationEth?: number;
  // The chain's native currency symbol, for the amounts on this bar.
  nativeLabel?: string;
  // V2 only, secondary: how far the pool price has moved through the whole
  // launch range. A launch graduates early in its range, so this is a
  // separate, clearly labelled figure, never the bar.
  rangePercent?: number | null;
}) {
  const precomputed = percent !== undefined;
  const pct = graduated ? 100 : precomputed ? (percent ?? 0) : ethCollected !== null ? bondingPercent(ethCollected) : 0;
  const tokensRemaining = !graduated && !precomputed && ethCollected !== null ? tokensRemainingToGraduation(ethCollected) : 0;
  const v4 = venue === "v4";
  const poolValue = v4 && poolValueEth != null ? poolValueEth.toFixed(4) : null;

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
          <span>${symbol} is trading live on a locked Uniswap {v4 ? "V4" : "V3"} pool.</span>
          {ethCollected !== null && <span className="shrink-0 ml-3">{ethCollected.toFixed(4)} {nativeLabel} in pool</span>}
          {poolValue !== null && <span className="shrink-0 ml-3">{poolValue} {nativeLabel} of value in pool</span>}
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
          <GraduationCap size={14} /> {v4 ? "Pool value → graduation" : "Bonding curve → graduation"}
        </span>
        <b className="font-mono text-gold">{precomputed && percent == null ? "—" : `${pct.toFixed(precomputed && pct > 0 && pct < 1 ? 1 : 0)}%`}</b>
      </div>
      <div className="h-2.5 rounded-full bg-bg/70 border border-line overflow-hidden">
        <div className="h-full bg-grad-gold transition-[width] duration-700 ease-out" style={{ width: `${pct}%` }} />
      </div>
      <div className="flex justify-between text-xs text-muted mt-2">
        <span>
          {v4
            ? `$${symbol} graduates once its pool has collected ${graduationEth ?? GRADUATION_ETH_THRESHOLD} ${nativeLabel} of value. The liquidity is locked in its Uniswap V4 pool for good, so it trades there from the first block on.`
            : `When the curve fills, liquidity migrates to a locked Uniswap V3 pool and $${symbol} hits the open market.`}
        </span>
        {ethCollected !== null && <span className="shrink-0 ml-3">{ethCollected.toFixed(4)} {nativeLabel} in pool</span>}
        {poolValue !== null && (
          <span className="shrink-0 ml-3 font-mono">
            {poolValue} / {graduationEth ?? GRADUATION_ETH_THRESHOLD} {nativeLabel}
          </span>
        )}
      </div>
      {v4 && rangePercent != null && (
        <div
          className="text-xs text-muted mt-1 text-right"
          title="How far the pool price has moved through the launch's whole price range. Graduation comes long before the end of the range, so this is not graduation progress."
        >
          Launch range sold through: {rangePercent.toFixed(rangePercent > 0 && rangePercent < 1 ? 1 : 0)}%
        </div>
      )}
      {tokensRemaining > 0 && (
        <div className="text-xs text-muted mt-1 text-right">
          {tokensRemaining.toLocaleString(undefined, { maximumFractionDigits: 0 })} {symbol} left to sell before graduation
        </div>
      )}
    </div>
  );
}
