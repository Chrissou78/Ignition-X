// Every calibratable number in the engine, in one file.
//
// The design (spec section 12) deliberately fixes the MECHANISMS and leaves the
// NUMBERS open, because each of these should be set against backtested depth
// and volatility rather than chosen at the keyboard. They live together so a
// calibration pass is one file to read and one file to diff, and so nobody has
// to grep for a magic constant buried in a formula.
//
// Values below are the spec's worked examples and starting points. They are
// NOT validated for production.

export interface MarketParams {
  /** Maintenance margin, bps of current notional. Spec's 20x example uses 1.25%. */
  mmBps: bigint;
  /** Borrow rate per hour, bps of borrowed principal. The primary revenue line. */
  borrowRateBpsPerHour: bigint;
  /** Ceiling on the skew rate in either direction, bps per hour. */
  maxSkewBps: bigint;
  /** Skew sensitivity: bps of rate per full bps of book imbalance. */
  skewSlope: bigint;
  /** Multiplier applied to the short-side skew once net short exceeds the allowance. */
  skewEscalationFactor: bigint;
  /** Liquidation penalty, bps of the notional closed. */
  liquidationPenaltyBps: bigint;
  /** Performance fee on a winning close, bps of realised profit. 5% = 500. */
  performanceFeeBps: bigint;
  /** Partial close restores equity to this multiple of maintenance margin. */
  partialCloseTargetMultiple: bigint;
  /** Warning stage fires below this multiple of maintenance margin. */
  warningMultiple: bigint;
  /** Permitted liquidation price impact, bps. Drives max position size. */
  impactBps: bigint;
  /** Stress haircut applied to measured depth before tiering. */
  depthHaircutBps: bigint;
  /** Halt the market when Pyth's confidence band exceeds this fraction of price. */
  confidenceBreakerBps: bigint;
  /** Net-short allowance as a fraction of the insurance fund balance. */
  netShortAllowanceBps: bigint;
  /** How long net-short drift must persist before any position is force-closed. */
  driftGraceMs: number;
}

export const DEFAULT_MARKET_PARAMS: MarketParams = {
  mmBps: 125n,
  borrowRateBpsPerHour: 1n,
  maxSkewBps: 50n,
  skewSlope: 100n,
  skewEscalationFactor: 5n,
  liquidationPenaltyBps: 50n,
  performanceFeeBps: 500n,
  partialCloseTargetMultiple: 3n,
  warningMultiple: 2n,
  impactBps: 50n,
  depthHaircutBps: 3_000n,
  confidenceBreakerBps: 100n,
  netShortAllowanceBps: 2_000n,
  driftGraceMs: 10 * 60 * 1_000,
};

/**
 * Force-closing a short for imbalance still charges the performance fee on any
 * profit realised. The trader keeps 95% of a gain they did not choose to take,
 * and the alternative — waiving it — is expensive precisely because the
 * selection ranks the MOST profitable shorts first. Flip this one constant if
 * that trade-off is reconsidered.
 */
export const FORCE_CLOSE_CHARGES_PERFORMANCE_FEE = true;
