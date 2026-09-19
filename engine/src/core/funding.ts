// Funding, in two components with two different destinations.
//
//   BORROW — charged on borrowed principal, both sides, platform revenue.
//            Matched positions deploy no capital, so this is a spread rather
//            than a pass-through cost. That is intentional and is the primary
//            revenue line.
//
//   SKEW   — the heavy side pays, the light side receives, pro-rata on
//            notional. THE PLATFORM TAKES NOTHING FROM THIS LINE. It is not
//            revenue; it is the steering mechanism that pulls the book toward
//            balance and shrinks the capital the fund must deploy.
//
// The awkward case the spec did not cover: a 100% long book has no light side
// to receive the skew, which is exactly when the skew most needs to bite.
// Dropping it would remove the incentive at the worst moment, and paying it to
// the platform would quietly turn a steering mechanism into revenue. So
// unmatched skew goes to the INSURANCE FUND, which is non-distributable — the
// incentive survives and the platform still takes nothing.
import { BPS, applyBpsUp, maxBig, mulDiv } from "./money.js";
import type { MarketParams } from "./config.js";
import { netExposure } from "./book.js";
import { currentNotional } from "./position.js";
import type { BookState, Position } from "./types.js";

export interface FundingRound {
  /** Position id -> signed USD. Positive means the trader owes. */
  perPosition: Map<string, bigint>;
  /** Skew with no counterparty to receive it. Non-distributable. */
  toInsuranceFund: bigint;
  /** Borrow interest collected this round. Revenue. */
  totalBorrowRevenue: bigint;
}

export function borrowedPrincipal(p: Position): bigint {
  return maxBig(0n, p.notional - p.collateral);
}

export function borrowCharge(p: Position, rateBpsPerHour: bigint, hours: bigint): bigint {
  if (hours <= 0n) return 0n;
  return applyBpsUp(borrowedPrincipal(p) * hours, rateBpsPerHour);
}

/**
 * Signed skew rate in bps per hour. Positive means longs pay shorts.
 *
 * Proportional to the book's imbalance so a nearly-flat book is nearly free,
 * clamped so it can never become confiscatory, and multiplied by an escalation
 * factor on the short side once net-short drift is past its allowance.
 */
export function skewRateBps(
  b: BookState,
  slope: bigint,
  maxSkew: bigint,
  escalated: boolean,
  escalationFactor: bigint,
): bigint {
  const total = b.longOi + b.shortOi;
  if (total === 0n) return 0n;

  const imbalanceBps = mulDiv(netExposure(b), BPS, total);
  let rate = mulDiv(imbalanceBps, slope, BPS);

  if (escalated && rate < 0n) rate *= escalationFactor;

  if (rate > maxSkew) return maxSkew;
  const floor = escalated ? -maxSkew * escalationFactor : -maxSkew;
  if (rate < floor) return floor;
  return rate;
}

export function accrueFunding(
  positions: Position[],
  b: BookState,
  mark: bigint,
  params: MarketParams,
  hours: bigint,
  escalated: boolean,
): FundingRound {
  const perPosition = new Map<string, bigint>();
  let totalBorrowRevenue = 0n;
  let toInsuranceFund = 0n;

  if (hours <= 0n) return { perPosition, toInsuranceFund, totalBorrowRevenue };

  const inMarket = positions.filter((p) => p.marketId === b.marketId);

  for (const p of inMarket) {
    const charge = borrowCharge(p, params.borrowRateBpsPerHour, hours);
    totalBorrowRevenue += charge;
    perPosition.set(p.id, charge);
  }

  const rate = skewRateBps(b, params.skewSlope, params.maxSkewBps, escalated, params.skewEscalationFactor);
  if (rate === 0n) return { perPosition, toInsuranceFund, totalBorrowRevenue };

  const payingSide = rate > 0n ? "long" : "short";
  const magnitude = rate > 0n ? rate : -rate;

  let collected = 0n;
  for (const p of inMarket) {
    if (p.side !== payingSide) continue;
    const owed = applyBpsUp(currentNotional(p, mark) * hours, magnitude);
    collected += owed;
    perPosition.set(p.id, (perPosition.get(p.id) ?? 0n) + owed);
  }
  if (collected === 0n) return { perPosition, toInsuranceFund, totalBorrowRevenue };

  const receivers = inMarket.filter((p) => p.side !== payingSide);
  const receiverOi = receivers.reduce((sum, p) => sum + currentNotional(p, mark), 0n);

  if (receiverOi === 0n) {
    // No light side. The incentive still has to bite, so it goes to the
    // insurance fund rather than being dropped or booked as revenue.
    return { perPosition, toInsuranceFund: collected, totalBorrowRevenue };
  }

  let distributed = 0n;
  for (const p of receivers) {
    const share = mulDiv(collected, currentNotional(p, mark), receiverOi);
    distributed += share;
    perPosition.set(p.id, (perPosition.get(p.id) ?? 0n) - share);
  }

  // Pro-rata truncation leaves a few wei behind. It cannot stay unassigned or
  // the round stops balancing, and it must not become revenue.
  toInsuranceFund = collected - distributed;

  return { perPosition, toInsuranceFund, totalBorrowRevenue };
}
