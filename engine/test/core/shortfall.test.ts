import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import type { Position } from "../../src/core/types.js";
import { shortfallAmount, adlScore, rankForAdl, coverShortfall } from "../../src/core/shortfall.js";

function pos(over: Partial<Position> & { id: string }): Position {
  return {
    accountId: "a", marketId: "SOL", side: "long",
    collateral: 500n * USD, notional: 10_000n * USD,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
    ...over,
  };
}

describe("shortfallAmount", () => {
  it("is zero when the close lands above the bankruptcy price", () => {
    expect(shortfallAmount(pos({ id: "1" }), 96n * PRICE)).toBe(0n);
  });

  it("is the negative equity when the close gaps through bankruptcy", () => {
    // 500 collateral on 10,000 notional: bankruptcy is at 95.
    expect(shortfallAmount(pos({ id: "1" }), 94n * PRICE)).toBe(100n * USD);
  });

  it("is symmetric for a short gapping upward", () => {
    expect(shortfallAmount(pos({ id: "1", side: "short" }), 106n * PRICE)).toBe(100n * USD);
  });
});

describe("adlScore", () => {
  it("ranks a more profitable position ahead of a less profitable one at equal leverage", () => {
    const rich = pos({ id: "rich" });
    const poor = pos({ id: "poor" });
    expect(adlScore(rich, 120n * PRICE)).toBeGreaterThan(adlScore(poor, 105n * PRICE));
  });

  it("ranks a more leveraged position ahead at equal profit percentage", () => {
    const levered = pos({ id: "l", collateral: 500n * USD, notional: 10_000n * USD });
    const modest = pos({ id: "m", collateral: 2_000n * USD, notional: 10_000n * USD });
    expect(adlScore(levered, 110n * PRICE)).toBeGreaterThan(adlScore(modest, 110n * PRICE));
  });

  it("is zero or below for a losing position, which should never be deleveraged first", () => {
    expect(adlScore(pos({ id: "1" }), 98n * PRICE)).toBeLessThanOrEqual(0n);
  });
});

describe("rankForAdl", () => {
  it("returns positions most-profitable-and-most-levered first", () => {
    const a = pos({ id: "a", collateral: 500n * USD });
    const b = pos({ id: "b", collateral: 5_000n * USD });
    expect(rankForAdl([b, a], 120n * PRICE).map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("is stable and does not mutate its input", () => {
    const input = [pos({ id: "a" }), pos({ id: "b" })];
    const copy = [...input];
    rankForAdl(input, 120n * PRICE);
    expect(input).toEqual(copy);
  });
});

describe("coverShortfall", () => {
  it("takes the whole shortfall from the insurance fund when it can", () => {
    const w = coverShortfall(100n * USD, 1_000n * USD, [], 100n * PRICE);
    expect(w.fromInsuranceFund).toBe(100n * USD);
    expect(w.remaining).toBe(0n);
    expect(w.adlQueue).toEqual([]);
  });

  it("drains the fund and queues ADL for the rest", () => {
    const cps = [pos({ id: "a" }), pos({ id: "b", collateral: 5_000n * USD })];
    const w = coverShortfall(500n * USD, 200n * USD, cps, 120n * PRICE);
    expect(w.fromInsuranceFund).toBe(200n * USD);
    expect(w.remaining).toBe(300n * USD);
    expect(w.adlQueue.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("does nothing when there is no shortfall", () => {
    const w = coverShortfall(0n, 1_000n * USD, [pos({ id: "a" })], 100n * PRICE);
    expect(w.fromInsuranceFund).toBe(0n);
    expect(w.adlQueue).toEqual([]);
  });

  it("queues only profitable counterparties, since a loser has nothing to give back", () => {
    const w = coverShortfall(500n * USD, 0n, [pos({ id: "losing" })], 98n * PRICE);
    expect(w.adlQueue).toEqual([]);
  });
});
