import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position } from "../../src/core/types.js";
import { closePosition } from "../../src/core/fees.js";

const params = DEFAULT_MARKET_PARAMS;

function longPos(over: Partial<Position> = {}): Position {
  return {
    id: "p1", accountId: "a1", marketId: "SOL", side: "long",
    collateral: 500n * USD, notional: 10_000n * USD,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
    ...over,
  };
}

describe("closePosition", () => {
  it("charges 5% of profit on a winning close", () => {
    const out = closePosition(longPos(), 110n * PRICE, BPS, "trader", params);
    expect(out.realisedPnl).toBe(1_000n * USD);
    expect(out.performanceFee).toBe(50n * USD);
    expect(out.netToTrader).toBe(950n * USD);
  });

  it("charges nothing on a losing close, and does not offset it against anything", () => {
    const out = closePosition(longPos(), 90n * PRICE, BPS, "trader", params);
    expect(out.realisedPnl).toBe(-1_000n * USD);
    expect(out.performanceFee).toBe(0n);
    expect(out.netToTrader).toBe(-1_000n * USD);
  });

  it("charges nothing on a flat close", () => {
    const out = closePosition(longPos(), 100n * PRICE, BPS, "trader", params);
    expect(out.performanceFee).toBe(0n);
  });

  it("prorates realised PnL and the fee across a partial close", () => {
    const out = closePosition(longPos(), 110n * PRICE, 5_000n, "trader", params);
    expect(out.realisedPnl).toBe(500n * USD);
    expect(out.performanceFee).toBe(25n * USD);
  });

  it("rounds the fee up, so the system never loses value to rounding", () => {
    const out = closePosition(longPos({ notional: 1n, entryPrice: 100n * PRICE }), 300n * PRICE, BPS, "trader", params);
    expect(out.realisedPnl).toBe(2n);
    expect(out.performanceFee).toBe(1n);
  });

  it("still charges the fee on a force-closed winning short, per the documented decision", () => {
    const p = longPos({ side: "short" });
    const out = closePosition(p, 90n * PRICE, BPS, "force_close", params);
    expect(out.realisedPnl).toBe(1_000n * USD);
    expect(out.performanceFee).toBe(50n * USD);
  });

  it("charges the fee on an ADL close too, since the profit is real", () => {
    const out = closePosition(longPos(), 110n * PRICE, BPS, "adl", params);
    expect(out.performanceFee).toBe(50n * USD);
  });

  it("rejects a fraction outside 0..BPS rather than silently clamping", () => {
    expect(() => closePosition(longPos(), 110n * PRICE, BPS + 1n, "trader", params)).toThrow(/fraction/i);
  });
});
