// Position arithmetic. Pure, side-aware, and the source of every number a
// trader sees on their position row.
import { BPS, mulDiv, mulDivUp } from "./money.js";
import type { Position } from "./types.js";

/**
 * Position VALUE at the current mark — not exposure, so it is side-independent.
 * Maintenance margin keys off this rather than entry notional because that is
 * what traders see on every other venue and will compare against.
 */
export function currentNotional(p: Position, mark: bigint): bigint {
  return mulDiv(p.notional, mark, p.entryPrice);
}

export function unrealisedPnl(p: Position, mark: bigint): bigint {
  const delta = p.side === "long" ? mark - p.entryPrice : p.entryPrice - mark;
  return mulDiv(p.notional, delta, p.entryPrice);
}

export function equity(p: Position, mark: bigint): bigint {
  return p.collateral + unrealisedPnl(p, mark) - p.fundingOwed;
}

export function maintenanceMargin(p: Position, mark: bigint, mmBps: bigint): bigint {
  return mulDivUp(currentNotional(p, mark), mmBps, BPS);
}

/** Leverage in bps: 20x is 200_000n. */
export function leverage(p: Position): bigint {
  if (p.collateral <= 0n) {
    throw new Error("leverage: position has no collateral");
  }
  return mulDiv(p.notional, BPS, p.collateral);
}

/**
 * The mark at which equity falls to maintenance margin.
 *
 * Closed form, derived by setting equity(m) = maintenanceMargin(m) and solving
 * for m. Both sides carry an m, which is why this is not simply
 * "entry minus the buffer".
 *
 *   long:  m = e·(N − c + f)·BPS / (N·(BPS − mm))
 *   short: m = e·(N + c − f)·BPS / (N·(BPS + mm))
 *
 * where e = entry price, N = entry notional, c = collateral, f = funding owed.
 *
 * Rounded UP for a long and DOWN for a short — in both cases toward entry, so
 * the engine liquidates a touch early rather than a touch late. At 20x the
 * whole buffer is 3.75%; erring late is how a rounding choice becomes a
 * shortfall.
 */
export function liquidationPrice(p: Position, mmBps: bigint): bigint {
  const solvent = p.notional - p.collateral + p.fundingOwed;
  if (p.side === "long") {
    return mulDivUp(p.entryPrice * BPS, solvent, p.notional * (BPS - mmBps));
  }
  const shortSolvent = p.notional + p.collateral - p.fundingOwed;
  return mulDiv(p.entryPrice * BPS, shortSolvent, p.notional * (BPS + mmBps));
}

/**
 * The mark at which equity reaches exactly zero. Closing worse than this
 * produces a shortfall that the insurance fund must cover (see shortfall.ts).
 */
export function bankruptcyPrice(p: Position): bigint {
  const solvent = p.notional - p.collateral + p.fundingOwed;
  if (p.side === "long") {
    return mulDivUp(p.entryPrice, solvent, p.notional);
  }
  return mulDiv(p.entryPrice, p.notional + p.collateral - p.fundingOwed, p.notional);
}
