import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS, applyBpsUp } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position } from "../../src/core/types.js";
import { closePosition } from "../../src/core/fees.js";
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

/**
 * The survivor of a partial close, settled the way tick.ts settles it:
 * notional reduced by f, collateral moved by the realised PnL net of the
 * performance fee and by the penalty. Anything less is a position holding
 * collateral the close already spent.
 */
function settle(p: Position, mark: bigint, f: bigint): Position {
  const penalty = applyBpsUp((currentNotional(p, mark) * f) / BPS, params.liquidationPenaltyBps);
  const outcome = closePosition(p, mark, f, "liquidation", params);
  return {
    ...p,
    notional: p.notional - (p.notional * f) / BPS,
    collateral: p.collateral + outcome.netToTrader - penalty,
  };
}

/** T·M on the post-close position — what the ladder solved the fraction for. */
function targetEquity(after: Position, mark: bigint): bigint {
  return maintenanceMargin(after, mark, params.mmBps) * params.partialCloseTargetMultiple;
}

describe("partialCloseFractionBps", () => {
  it("closes exactly enough to land post-close equity on the target multiple", () => {
    const p = longPos();
    const mark = 9_680n * PRICE / 100n;
    const f = partialCloseFractionBps(p, mark, params);

    expect(f).toBeGreaterThan(0n);
    expect(f).toBeLessThan(BPS);
    expect(f).toBe(5_816n);

    // The post-close equity is the whole assertion, and "the ladder now returns
    // none" is far too weak to carry it: reconstructing the survivor as merely
    // `collateral - penalty` — omitting the realised PnL the close crystallises
    // — leaves ~5x slack. Every f from 1,208 to 9,999 satisfies that version
    // against a true answer of 5,816, so it cannot detect a materially wrong
    // fraction. Settle the survivor the way tick.ts does, then check the number
    // the derivation actually solved for.
    const eAfter = equity(settle(p, mark, f), mark);
    const target = targetEquity(settle(p, mark, f), mark);

    expect(eAfter).toBe(151_850_560n);
    expect(target).toBe(151_879_200n);
    expect(eAfter).toBeLessThanOrEqual(target);

    // f is truncated to whole bps, so it lands just SHORT of the target rather
    // than on it — one bps more and the close overshoots. That pair of bounds
    // is what pins the fraction: 5,816 satisfies both and no other value does.
    // (Undershooting is the safe side. The ladder's "none" threshold is 2x
    // maintenance, not the 3x it aims for, so a wei short of target is still
    // comfortably out of the warning band.)
    const oneMore = settle(p, mark, f + 1n);
    expect(equity(oneMore, mark)).toBeGreaterThan(targetEquity(oneMore, mark));

    expect(evaluateLadder(settle(p, mark, f), mark, params).kind).toBe("none");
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
