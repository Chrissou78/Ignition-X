// The performance fee, charged per position on each winning close.
//
// Losses do NOT offset. A trader who makes 1,000 and loses 900 pays 50 on a net
// 100 — an effective 50% rate on their actual result. That is a deliberate
// choice recorded in the spec, and it is the line most likely to generate
// complaints, so the UI shows the fee on every close rather than netting it
// away quietly.
import { BPS, applyBpsUp, mulDiv } from "./money.js";
import { FORCE_CLOSE_CHARGES_PERFORMANCE_FEE, type MarketParams } from "./config.js";
import { unrealisedPnl } from "./position.js";
import type { Position } from "./types.js";

export type CloseReason = "trader" | "liquidation" | "force_close" | "adl";

export interface CloseOutcome {
  realisedPnl: bigint;
  performanceFee: bigint;
  /** Realised PnL after the fee. Negative on a loss. */
  netToTrader: bigint;
}

export function closePosition(
  p: Position,
  closePrice: bigint,
  fractionBps: bigint,
  reason: CloseReason,
  params: MarketParams,
): CloseOutcome {
  if (fractionBps <= 0n || fractionBps > BPS) {
    throw new Error(`closePosition: fraction ${fractionBps} outside 1..${BPS}`);
  }

  const realisedPnl = mulDiv(unrealisedPnl(p, closePrice), fractionBps, BPS);

  const feeApplies =
    realisedPnl > 0n && (reason !== "force_close" || FORCE_CLOSE_CHARGES_PERFORMANCE_FEE);

  const performanceFee = feeApplies ? applyBpsUp(realisedPnl, params.performanceFeeBps) : 0n;

  return { realisedPnl, performanceFee, netToTrader: realisedPnl - performanceFee };
}
