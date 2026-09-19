// The three-stage ladder, evaluated on every price push rather than on a timer.
//
// At 20x the initial margin is 5% of notional and maintenance is 1.25%, so the
// whole buffer is a ~3.75% adverse move. Majors cover that in minutes, which is
// why the warning stage exists at all: deleveraging a position back to health
// is far better for both the trader and the book than closing it out.
import { BPS, applyBps, applyBpsUp, mulDiv } from "./money.js";
import type { MarketParams } from "./config.js";
import { currentNotional, equity, maintenanceMargin } from "./position.js";
import type { Position } from "./types.js";

export type LadderAction =
  | { kind: "none" }
  | { kind: "partial"; closeFractionBps: bigint; penalty: bigint }
  | { kind: "full"; penalty: bigint };

/**
 * What fraction of the position must close to restore health.
 *
 * Closing converts unrealised PnL to realised, so total equity is unchanged
 * except for the penalty, while maintenance margin falls in proportion to the
 * notional closed. Setting post-close equity equal to the target multiple of
 * post-close maintenance and solving for the fraction f:
 *
 *     E − f·P  =  T · M · (1 − f)
 *     f        =  (T·M − E) / (T·M − P)
 *
 * where E = equity, M = maintenance margin, P = penalty on a full close and
 * T = the target multiple. When T·M <= P no fraction helps — the penalty eats
 * the position faster than closing repairs it — and the caller must escalate to
 * a full liquidation instead. That is returned as BPS (100%).
 */
export function partialCloseFractionBps(p: Position, mark: bigint, params: MarketParams): bigint {
  const e = equity(p, mark);
  const m = maintenanceMargin(p, mark, params.mmBps);
  const target = m * params.partialCloseTargetMultiple;
  const fullPenalty = applyBpsUp(currentNotional(p, mark), params.liquidationPenaltyBps);

  const denominator = target - fullPenalty;
  if (denominator <= 0n) return BPS;

  const numerator = target - e;
  if (numerator <= 0n) return 0n;

  const f = mulDiv(numerator, BPS, denominator);
  return f >= BPS ? BPS : f;
}

export function evaluateLadder(p: Position, mark: bigint, params: MarketParams): LadderAction {
  const e = equity(p, mark);
  const m = maintenanceMargin(p, mark, params.mmBps);

  if (e <= m) {
    return { kind: "full", penalty: applyBpsUp(currentNotional(p, mark), params.liquidationPenaltyBps) };
  }

  if (e >= m * params.warningMultiple) return { kind: "none" };

  const f = partialCloseFractionBps(p, mark, params);
  if (f >= BPS) {
    return { kind: "full", penalty: applyBpsUp(currentNotional(p, mark), params.liquidationPenaltyBps) };
  }

  const closedNotional = mulDiv(currentNotional(p, mark), f, BPS);
  return { kind: "partial", closeFractionBps: f, penalty: applyBpsUp(closedNotional, params.liquidationPenaltyBps) };
}

/**
 * Half the penalty builds the insurance fund, half is revenue. The insurance
 * fund is accounted separately and is NOT distributable — it is not part of
 * fund equity and it is not part of the 50/50 split.
 *
 * An odd wei goes to the insurance fund. That is the conservative direction and
 * keeps the split from being a slow leak toward revenue.
 */
export function splitPenalty(penalty: bigint): { toInsuranceFund: bigint; toRevenue: bigint } {
  const toRevenue = applyBps(penalty, 5_000n);
  return { toInsuranceFund: penalty - toRevenue, toRevenue };
}
