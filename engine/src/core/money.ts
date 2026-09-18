// Fixed-point arithmetic for the position engine.
//
// There is no floating point anywhere below this line and there must not be
// one anywhere above it either. A perp book at 20x turns a 1-wei rounding
// slip into a real margin discrepancy within a day of accrual, and a float
// cannot represent 0.1 USDC exactly to begin with.
//
// Three scales, and only three:
//   USD   — 6dp, matching USDC's native decimals, for every monetary amount
//   PRICE — 8dp, for every price
//   BPS   — basis points, for every rate
//
// Rounding is DIRECTIONAL and deliberate. Anything charged to a trader rounds
// up (`mulDivUp`, `applyBpsUp`); anything credited to a trader rounds down
// (`mulDiv`, `applyBps`). Pick the wrong one and the system leaks value one
// wei at a time across millions of accruals.

export const USD = 1_000_000n;
export const PRICE = 100_000_000n;
export const BPS = 10_000n;

/** a*b/d, truncated toward zero. Symmetric for negatives, so PnL signs behave. */
export function mulDiv(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error("mulDiv: division by zero");
  return (a * b) / d;
}

/** a*b/d, rounded AWAY from zero. Use for anything a trader is charged. */
export function mulDivUp(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error("mulDivUp: division by zero");
  const product = a * b;
  const quotient = product / d;
  if (product % d === 0n) return quotient;
  // Away from zero, not toward positive infinity: a negative charge is still
  // a charge, and softening it by sign would be a silent discount.
  return product < 0n !== d < 0n ? quotient - 1n : quotient + 1n;
}

/** Rate applied to an amount, rounded down. Credits. */
export function applyBps(amount: bigint, bps: bigint): bigint {
  return mulDiv(amount, bps, BPS);
}

/** Rate applied to an amount, rounded up. Charges. */
export function applyBpsUp(amount: bigint, bps: bigint): bigint {
  return mulDivUp(amount, bps, BPS);
}

export function absBig(a: bigint): bigint {
  return a < 0n ? -a : a;
}

export function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}
