// What happens when a liquidation lands worse than the bankruptcy price.
//
// Internalisation is what makes this necessary. A matched long and short pay
// each other, so when the long's loss exceeds the collateral it posted, the
// short's profit has no source. Something has to make the difference: first the
// insurance fund, and when that is exhausted, auto-deleveraging against the
// counterparties who are furthest ahead.
import { BPS, minBig, mulDiv } from "./money.js";
import { equity, leverage, unrealisedPnl } from "./position.js";
import type { Position } from "./types.js";

/** How far past zero equity the close landed. Zero when the close was clean. */
export function shortfallAmount(p: Position, closePrice: bigint): bigint {
  const e = equity(p, closePrice);
  return e < 0n ? -e : 0n;
}

/**
 * ADL ranking score: profit percentage times leverage.
 *
 * The same shape every major venue uses, and for the same reason — the traders
 * who benefited most from the move, with the least of their own capital at
 * risk, are the ones asked to give some of it back. A losing position scores at
 * or below zero and is never deleveraged.
 */
export function adlScore(p: Position, mark: bigint): bigint {
  if (p.collateral <= 0n) return 0n;
  const pnl = unrealisedPnl(p, mark);
  if (pnl <= 0n) return pnl;
  const pnlPctBps = mulDiv(pnl, BPS, p.collateral);
  return mulDiv(pnlPctBps, leverage(p), BPS);
}

export function rankForAdl(positions: Position[], mark: bigint): Position[] {
  return [...positions].sort((a, b) => {
    const diff = adlScore(b, mark) - adlScore(a, mark);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });
}

export interface Waterfall {
  fromInsuranceFund: bigint;
  /** Still uncovered after the fund is drained. Must be met by ADL. */
  remaining: bigint;
  /** Counterparties in the order they would be deleveraged. */
  adlQueue: Position[];
}

export function coverShortfall(
  shortfall: bigint,
  insuranceBalance: bigint,
  counterparties: Position[],
  mark: bigint,
): Waterfall {
  if (shortfall <= 0n) {
    return { fromInsuranceFund: 0n, remaining: 0n, adlQueue: [] };
  }

  const fromInsuranceFund = minBig(shortfall, insuranceBalance > 0n ? insuranceBalance : 0n);
  const remaining = shortfall - fromInsuranceFund;
  if (remaining === 0n) {
    return { fromInsuranceFund, remaining: 0n, adlQueue: [] };
  }

  const profitable = counterparties.filter((p) => adlScore(p, mark) > 0n);
  return { fromInsuranceFund, remaining, adlQueue: rankForAdl(profitable, mark) };
}
