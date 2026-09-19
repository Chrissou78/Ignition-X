// Leverage is measured, not chosen.
import { BPS, applyBps, minBig, mulDiv } from "./money.js";
import type { MarketParams } from "./config.js";

export interface DepthSample {
  /** USD 6dp required to move the aggregated routable price by 1%. */
  depthUsd: bigint;
  at: Date;
}

export interface Market {
  id: string;
  params: MarketParams;
  /** null means the market is not listed at all. */
  currentMaxLeverage: bigint | null;
  /**
   * Set by the tick when Pyth's confidence band exceeds the breaker, cleared
   * when it narrows again.
   *
   * A wide band halts new positions AND pauses liquidations. The pause is a
   * decision the tick makes and discards within one call; the halt has to
   * OUTLIVE the tick, because whatever serves an open request runs in a
   * different process and has no other way to learn the band was wide. Without
   * this field `validateOpen`'s `halted` argument has no supplier and the
   * "halts new positions" half of the breaker does not exist.
   */
  halted: boolean;
  /**
   * When funding was last accrued THROUGH. Funding is an hourly charge, but a
   * tick fires on every price push — several times a second. Without a marker
   * of its own the engine would re-accrue the same hour on every tick and turn
   * a 1bp rate into a confiscatory one.
   */
  lastFundingAt: Date;
}

const UPGRADE_WINDOW_MS = 24 * 60 * 60 * 1_000;

const USD_SCALE = 1_000_000n;
const TIERS: ReadonlyArray<{ minDepth: bigint; leverage: bigint }> = [
  { minDepth: 5_000_000n * USD_SCALE, leverage: 20n },
  { minDepth: 1_000_000n * USD_SCALE, leverage: 10n },
  { minDepth: 250_000n * USD_SCALE, leverage: 5n },
];

/**
 * Exit liquidity in a crowded move, not entry liquidity in a calm one. Opening
 * happens when the book is quiet; liquidating happens when everyone is hitting
 * the same side, and the depth that matters is the second one.
 */
export function haircutDepth(raw: bigint, haircutBps: bigint): bigint {
  return applyBps(raw, BPS - haircutBps);
}

export function tierForDepth(depthUsd: bigint): bigint | null {
  for (const tier of TIERS) {
    if (depthUsd >= tier.minDepth) return tier.leverage;
  }
  return null;
}

/**
 * Tier changes are deliberately asymmetric.
 *
 * An UPGRADE requires the deeper reading to have held across the whole 24h
 * window, so a single thick hour does not hand out 20x. A DOWNGRADE applies on
 * the latest reading with no waiting period — but note that the caller applies
 * a downgrade to NEW positions only. Retroactively tightening margin on an open
 * position liquidates a trader for something they did not do.
 */
export function effectiveMaxLeverage(
  current: bigint | null,
  samples: DepthSample[],
  now: Date,
  haircutBps: bigint,
): bigint | null {
  if (samples.length === 0) return current;

  const sorted = [...samples].sort((a, b) => b.at.getTime() - a.at.getTime());
  const latest = sorted[0]!;
  const candidate = tierForDepth(haircutDepth(latest.depthUsd, haircutBps));

  if (candidate === null) return null;
  if (current === null || candidate <= current) return candidate;

  // Upgrade path: every sample INSIDE the window must already support the new
  // tier. The break comes before the fold, so a reading older than the cutoff
  // never participates — a dip from two days ago must not block an upgrade the
  // last 24h has earned. `worst` seeds from the latest reading so that a book
  // whose samples are all stale still evaluates against something.
  const cutoff = now.getTime() - UPGRADE_WINDOW_MS;
  let worst = latest.depthUsd;
  for (const s of sorted) {
    if (s.at.getTime() <= cutoff) break;
    worst = minBig(worst, s.depthUsd);
  }
  const sustained = tierForDepth(haircutDepth(worst, haircutBps));
  if (sustained === null) return current;
  return sustained >= candidate ? candidate : current;
}

/**
 * Max single position size, derived rather than picked.
 *
 * The binding constraint is that force-liquidating the position must not move
 * the price by more than a fraction of its own maintenance buffer — otherwise
 * the liquidation causes the very shortfall it exists to prevent. With depth D
 * measured to 1% and a permitted impact I:
 *
 *   max notional = I × D
 */
export function maxPositionNotional(depthUsd: bigint, impactBps: bigint): bigint {
  return mulDiv(depthUsd, impactBps, 100n);
}
