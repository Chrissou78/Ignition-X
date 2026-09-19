// Whether a position may open. Every risk limit the venue has, in one decision.
//
// Note what is NOT here: nothing about deposits, balances or payment. This
// answers "would the book accept this position", and Spec 3 separately answers
// "does this account have the collateral". Keeping them apart means this rule
// is testable without a ledger.
//
// A tier DOWNGRADE reaches traders through this function and only through it.
// Existing positions keep the leverage they opened at — retroactively
// tightening margin on an open position liquidates a trader for something they
// did not do.
import { BPS, mulDivUp } from "./money.js";
import { canOpenShort } from "./book.js";
import { maxPositionNotional, type Market } from "./market.js";
import type { BookState, Side } from "./types.js";

export interface OpenRequest {
  marketId: string;
  side: Side;
  collateral: bigint;
  notional: bigint;
}

export type OpenRejection =
  | "market_not_listed"
  | "market_halted"
  | "notional_not_positive"
  | "leverage_too_high"
  | "position_too_large"
  | "short_capacity_exhausted"
  | "collateral_too_small";

export type OpenDecision = { ok: true } | { ok: false; reason: OpenRejection };

/**
 * Checks run in order of how fundamental they are, so the rejection a trader
 * sees names the real obstacle rather than whichever limit happened to be
 * tested first.
 */
export function validateOpen(
  req: OpenRequest,
  market: Market,
  book: BookState,
  depthUsd: bigint,
  halted: boolean,
  minCollateral: bigint,
): OpenDecision {
  if (market.currentMaxLeverage === null) {
    return { ok: false, reason: "market_not_listed" };
  }
  if (halted) {
    return { ok: false, reason: "market_halted" };
  }
  if (req.collateral < minCollateral) {
    // Below this a liquidation costs more in gas and slippage than the
    // collateral is worth, so the position can never be closed economically.
    return { ok: false, reason: "collateral_too_small" };
  }

  // FIRST of the size checks, because every one that follows is a comparison
  // that a non-positive notional wins by default. The leverage ratio comes out
  // NEGATIVE and so is not `>` the limit; the size cap is not `>` the max; the
  // short-capacity branch does not run for a long at all. The only positivity
  // check the venue had was the `size > 0n` inside canOpenShort, which covers
  // one side of two and reports the wrong reason when it does fire.
  if (req.notional <= 0n) {
    return { ok: false, reason: "notional_not_positive" };
  }

  // Rounded UP, deliberately. Truncating the measured ratio would let a
  // position a hair over the tier through — 10,000 USD on 499,999,999 units of
  // collateral is ~20.00000004x, which floors to exactly 200,000n and passes a
  // 20x limit. A gate on platform risk should err toward rejection, the same
  // way every charge in this engine rounds against the trader.
  const leverageBps = mulDivUp(req.notional, BPS, req.collateral);
  if (leverageBps > market.currentMaxLeverage * BPS) {
    return { ok: false, reason: "leverage_too_high" };
  }

  if (req.notional > maxPositionNotional(depthUsd, market.params.impactBps)) {
    return { ok: false, reason: "position_too_large" };
  }

  if (req.side === "short" && !canOpenShort(book, req.notional)) {
    return { ok: false, reason: "short_capacity_exhausted" };
  }

  return { ok: true };
}
