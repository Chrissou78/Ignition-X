import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position } from "../../src/core/types.js";
import { currentNotional, equity, maintenanceMargin } from "../../src/core/position.js";
import { evaluateLadder, partialCloseFractionBps, splitPenalty } from "../../src/core/liquidation.js";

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

describe("evaluateLadder", () => {
  it("does nothing while the position is comfortably healthy", () => {
    expect(evaluateLadder(longPos(), 100n * PRICE, params).kind).toBe("none");
  });

  it("partially closes once equity falls below the warning multiple", () => {
    // Find a mark between maintenance and 2x maintenance.
    const p = longPos();
    const mark = 9_680n * PRICE / 100n; // 96.80
    const eq = equity(p, mark);
    const mm = maintenanceMargin(p, mark, params.mmBps);
    expect(eq).toBeGreaterThan(mm);
    expect(eq).toBeLessThan(mm * params.warningMultiple);
    expect(evaluateLadder(p, mark, params).kind).toBe("partial");
  });

  it("fully liquidates once equity reaches maintenance margin", () => {
    const action = evaluateLadder(longPos(), 9_600n * PRICE / 100n, params);
    expect(action.kind).toBe("full");
  });

  it("fully liquidates rather than partially when the position is already underwater", () => {
    expect(evaluateLadder(longPos(), 90n * PRICE, params).kind).toBe("full");
  });

  it("charges the penalty only on the closed portion of a partial", () => {
    const p = longPos();
    const mark = 9_680n * PRICE / 100n;
    const action = evaluateLadder(p, mark, params);
    if (action.kind !== "partial") throw new Error("expected partial");
    expect(action.closeFractionBps).toBeGreaterThan(0n);
    expect(action.closeFractionBps).toBeLessThan(BPS);
    expect(action.penalty).toBeLessThan(
      (10_000n * USD * params.liquidationPenaltyBps) / BPS,
    );
  });

  it("charges the full penalty on a full liquidation", () => {
    const action = evaluateLadder(longPos(), 9_600n * PRICE / 100n, params);
    if (action.kind !== "full") throw new Error("expected full");
    expect(action.penalty).toBeGreaterThan(0n);
  });

  it("treats a short symmetrically, firing on an upward move", () => {
    const p = longPos({ side: "short" });
    expect(evaluateLadder(p, 100n * PRICE, params).kind).toBe("none");
    expect(evaluateLadder(p, 105n * PRICE, params).kind).toBe("full");
  });
});

describe("partialCloseFractionBps", () => {
  it("closes enough that the position is no longer in the warning band", () => {
    const p = longPos();
    const mark = 9_680n * PRICE / 100n;
    const f = partialCloseFractionBps(p, mark, params);

    expect(f).toBeGreaterThan(0n);
    expect(f).toBeLessThan(BPS);

    // Reconstruct the position as it stands after the close and re-run the
    // ladder on it. Returning "none" is the whole point of a partial close —
    // asserting that directly beats asserting an inequality about the maths.
    const closedNotional = (currentNotional(p, mark) * f) / BPS;
    const penalty = (closedNotional * params.liquidationPenaltyBps) / BPS;
    const after: Position = {
      ...p,
      notional: p.notional - (p.notional * f) / BPS,
      collateral: p.collateral - penalty,
    };
    expect(evaluateLadder(after, mark, params).kind).toBe("none");
  });

  it("returns the full book when no partial close can restore health", () => {
    // Penalty large enough that closing never helps -> caller must escalate.
    const harsh = { ...params, liquidationPenaltyBps: 5_000n };
    const f = partialCloseFractionBps(longPos(), 9_650n * PRICE / 100n, harsh);
    expect(f).toBe(BPS);
  });
});

describe("splitPenalty", () => {
  it("halves the penalty between the insurance fund and revenue", () => {
    expect(splitPenalty(100n * USD)).toEqual({ toInsuranceFund: 50n * USD, toRevenue: 50n * USD });
  });

  it("gives an odd wei to the insurance fund rather than to revenue", () => {
    expect(splitPenalty(3n)).toEqual({ toInsuranceFund: 2n, toRevenue: 1n });
  });
});
