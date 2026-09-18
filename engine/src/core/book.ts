// Internalisation. The central economic fact of the venue lives in this file.
//
// Longs and shorts on the same asset offset each other: with 1,000,000 of long
// and 700,000 of short open, 700,000 is MATCHED — those traders pay each other
// and the platform deploys no capital against them. Only the 300,000 residual
// is hedged with real spot.
//
// Borrow interest, meanwhile, is charged on GROSS borrowed notional. Charging
// on gross while deploying against net is the spread the business runs on.
import { minBig } from "./money.js";
import { currentNotional } from "./position.js";
import type { BookState, Position } from "./types.js";

export function buildBook(marketId: string, positions: Position[], mark: bigint): BookState {
  let longOi = 0n;
  let shortOi = 0n;
  for (const p of positions) {
    if (p.marketId !== marketId) continue;
    const value = currentNotional(p, mark);
    if (p.side === "long") longOi += value;
    else shortOi += value;
  }
  return { marketId, longOi, shortOi };
}

/** The portion of the book that costs the fund nothing. */
export function matchedOi(b: BookState): bigint {
  return minBig(b.longOi, b.shortOi);
}

/** Signed. Positive is net long (hedgeable with spot); negative is net short (not). */
export function netExposure(b: BookState): bigint {
  return b.longOi - b.shortOi;
}

/**
 * How much more short can be opened.
 *
 * Shorts may only open up to open long interest, so the book can never be
 * OPENED into a net-short state. It can still DRIFT into one when longs close
 * or are liquidated — that case is drift.ts's problem, not this cap's.
 */
export function shortCapacity(b: BookState): bigint {
  const room = b.longOi - b.shortOi;
  return room > 0n ? room : 0n;
}

export function canOpenShort(b: BookState, size: bigint): boolean {
  return size > 0n && size <= shortCapacity(b);
}
