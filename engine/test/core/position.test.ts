import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS } from "../../src/core/money.js";
import type { Position } from "../../src/core/types.js";
import {
  currentNotional, unrealisedPnl, equity, maintenanceMargin,
  leverage, liquidationPrice, bankruptcyPrice,
} from "../../src/core/position.js";

// A 20x long: 500 USDC collateral, 10,000 USDC notional, entry at 100.
function longPos(over: Partial<Position> = {}): Position {
  return {
    id: "p1", accountId: "a1", marketId: "SOL",
    side: "long",
    collateral: 500n * USD,
    notional: 10_000n * USD,
    entryPrice: 100n * PRICE,
    fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
    ...over,
  };
}

const MM_BPS = 125n; // 1.25%

describe("currentNotional", () => {
  it("scales entry notional by the price ratio", () => {
    expect(currentNotional(longPos(), 110n * PRICE)).toBe(11_000n * USD);
  });

  it("is side-independent — it is position value, not exposure", () => {
    expect(currentNotional(longPos({ side: "short" }), 110n * PRICE)).toBe(11_000n * USD);
  });
});

describe("unrealisedPnl", () => {
  it("a long gains when the mark rises", () => {
    expect(unrealisedPnl(longPos(), 101n * PRICE)).toBe(100n * USD);
  });

  it("a long loses when the mark falls", () => {
    expect(unrealisedPnl(longPos(), 99n * PRICE)).toBe(-100n * USD);
  });

  it("a short gains when the mark falls", () => {
    expect(unrealisedPnl(longPos({ side: "short" }), 99n * PRICE)).toBe(100n * USD);
  });

  it("is zero at entry", () => {
    expect(unrealisedPnl(longPos(), 100n * PRICE)).toBe(0n);
  });
});

describe("equity", () => {
  it("is collateral plus PnL minus funding owed", () => {
    const p = longPos({ fundingOwed: 7n * USD });
    expect(equity(p, 101n * PRICE)).toBe(500n * USD + 100n * USD - 7n * USD);
  });

  it("goes negative once losses exceed collateral — this is the shortfall case", () => {
    expect(equity(longPos(), 94n * PRICE)).toBe(-100n * USD);
  });
});

describe("maintenanceMargin", () => {
  it("is a fraction of CURRENT notional", () => {
    // 1.25% of 11,000 = 137.5
    expect(maintenanceMargin(longPos(), 110n * PRICE, MM_BPS)).toBe(137_500_000n);
  });

  it("rounds UP on a notional that does not divide evenly by the rate", () => {
    // The case above cannot detect the rounding direction at all: 1.25% of
    // 11,000 is 137.5 exactly at 6dp, so truncating and rounding up agree.
    // One wei more of notional makes them differ. Up is the required direction
    // — maintenance margin is a requirement placed ON the trader, so a wei of
    // slack is a wei of margin the venue is not actually holding.
    const p = longPos({ notional: 10_000n * USD + 1n });
    // 1.25% of 10,000.000001 = 125.00000001250, which truncates to 125.000000.
    expect(maintenanceMargin(p, 100n * PRICE, MM_BPS)).toBe(125_000_001n);
  });
});

describe("leverage", () => {
  it("returns bps, so 10,000/500 is 20x", () => {
    expect(leverage(longPos())).toBe(200_000n);
  });

  it("throws rather than dividing by zero on a fully-eroded position", () => {
    expect(() => leverage(longPos({ collateral: 0n }))).toThrow(/collateral/i);
  });
});

describe("liquidationPrice", () => {
  it("for a long, sits just under the price where equity meets maintenance", () => {
    const p = longPos();
    const liq = liquidationPrice(p, MM_BPS);
    // Equity at the liquidation price must be at or just below maintenance.
    expect(equity(p, liq)).toBeLessThanOrEqual(maintenanceMargin(p, liq, MM_BPS));
    // One price tick higher and the position is still alive.
    expect(equity(p, liq + PRICE / 100n)).toBeGreaterThan(
      maintenanceMargin(p, liq + PRICE / 100n, MM_BPS),
    );
  });

  it("for a 20x long is roughly a 3.75% adverse move, as the spec states", () => {
    const liq = liquidationPrice(longPos(), MM_BPS);
    expect(liq).toBeGreaterThan(9_600n * PRICE / 100n); // > 96.00
    expect(liq).toBeLessThan(9_640n * PRICE / 100n);    // < 96.40
  });

  it("for a short, sits above entry", () => {
    const p = longPos({ side: "short" });
    const liq = liquidationPrice(p, MM_BPS);
    expect(liq).toBeGreaterThan(p.entryPrice);
    expect(equity(p, liq)).toBeLessThanOrEqual(maintenanceMargin(p, liq, MM_BPS));
  });

  it("accounts for accrued funding, moving a long's liquidation price up", () => {
    const clean = liquidationPrice(longPos(), MM_BPS);
    const indebted = liquidationPrice(longPos({ fundingOwed: 50n * USD }), MM_BPS);
    expect(indebted).toBeGreaterThan(clean);
  });
});

describe("bankruptcyPrice", () => {
  it("is where equity reaches exactly zero, below the liquidation price for a long", () => {
    const p = longPos();
    const bankrupt = bankruptcyPrice(p);
    expect(bankrupt).toBeLessThan(liquidationPrice(p, MM_BPS));
    expect(equity(p, bankrupt)).toBeLessThanOrEqual(0n);
    expect(equity(p, bankrupt + PRICE / 100n)).toBeGreaterThan(0n);
  });

  it("is above the liquidation price for a short", () => {
    const p = longPos({ side: "short" });
    expect(bankruptcyPrice(p)).toBeGreaterThan(liquidationPrice(p, MM_BPS));
  });
});
