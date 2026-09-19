// Net-short drift: the hole the short-open cap does not close.
//
// Shorts may only OPEN up to open long interest, so the book cannot be opened
// into a net-short state. But longs closing or being liquidated leaves short
// interest unmatched, and there is no way to hedge a net short — the platform
// cannot hold negative spot. This is the exact shape of a crash.
//
// Handling is ordered so that force-closing someone is the last resort, not the
// first response:
//
//   1. Escalating skew funding — shorts pay steeply, longs are paid to come in.
//   2. New shorts already refused by the standing cap in book.ts.
//   3. Force-close beyond the allowance, and only after drift has PERSISTED.
//
// A force-closed short did nothing wrong. It exits at fair oracle mark with no
// liquidation penalty, ranked the way ADL ranks, and every short can see its
// queue position in the UI before any of this happens.
import { applyBps } from "./money.js";
import { netExposure } from "./book.js";
import { currentNotional } from "./position.js";
import { adlScore, rankForAdl } from "./shortfall.js";
import type { BookState, Position } from "./types.js";

/** Unhedged net-short the platform will carry, sized against the insurance fund. */
export function netShortAllowance(insuranceBalance: bigint, allowanceBps: bigint): bigint {
  if (insuranceBalance <= 0n) return 0n;
  return applyBps(insuranceBalance, allowanceBps);
}

/** How far net short exposure has gone past what the allowance tolerates. */
export function driftExcess(b: BookState, allowance: bigint): bigint {
  const net = netExposure(b);
  if (net >= 0n) return 0n;
  const netShort = -net;
  return netShort > allowance ? netShort - allowance : 0n;
}

export type DriftState =
  | { kind: "within" }
  | { kind: "escalating"; excess: bigint; since: Date }
  | { kind: "reducing"; excess: bigint; since: Date };

export function assessDrift(
  b: BookState,
  allowance: bigint,
  since: Date | null,
  now: Date,
  graceMs: number,
): DriftState {
  const excess = driftExcess(b, allowance);
  if (excess === 0n) return { kind: "within" };

  const start = since ?? now;
  if (now.getTime() - start.getTime() > graceMs) {
    return { kind: "reducing", excess, since: start };
  }
  return { kind: "escalating", excess, since: start };
}

/**
 * Profitable shorts first in ADL order, then the rest.
 *
 * Shared by the selection and the displayed queue rank deliberately. If these
 * two ever computed the order separately and drifted apart, the rank a trader
 * sees in the UI would stop predicting who actually gets closed — which is the
 * one promise the visible queue makes.
 */
function deleveragingOrder(shorts: Position[], mark: bigint): Position[] {
  const profitable = shorts.filter((p) => adlScore(p, mark) > 0n);
  const rest = shorts.filter((p) => adlScore(p, mark) <= 0n);
  return [...rankForAdl(profitable, mark), ...rankForAdl(rest, mark)];
}

/**
 * Which shorts to force-close, and no more than necessary.
 *
 * Ranked the way ADL ranks — most profitable and most levered first — and
 * stopping the moment the accumulated notional covers the excess. Profitable
 * positions are taken first; if they cannot cover it, losing shorts follow,
 * because the alternative is carrying unhedgeable exposure the insurance fund
 * cannot back.
 */
export function selectForceCloses(shorts: Position[], excess: bigint, mark: bigint): Position[] {
  if (excess <= 0n) return [];

  const ordered = deleveragingOrder(shorts, mark);

  const picked: Position[] = [];
  let covered = 0n;
  for (const p of ordered) {
    if (covered >= excess) break;
    picked.push(p);
    covered += currentNotional(p, mark);
  }
  return picked;
}

/** 1-indexed queue position, shown on every short so the risk is visible in advance. */
export function queueRank(shorts: Position[], mark: bigint): Map<string, number> {
  return new Map(deleveragingOrder(shorts, mark).map((p, i) => [p.id, i + 1]));
}
