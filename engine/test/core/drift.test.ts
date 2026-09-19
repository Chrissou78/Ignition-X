import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import type { Position, BookState } from "../../src/core/types.js";
import { netShortAllowance, driftExcess, assessDrift, selectForceCloses, queueRank } from "../../src/core/drift.js";

const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });

function short(id: string, notional: bigint, collateral: bigint): Position {
  return {
    id, accountId: "a" + id, marketId: "SOL", side: "short",
    collateral, notional, entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
  };
}

const T0 = new Date("2026-09-18T12:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const GRACE = 10 * 60 * 1_000;

describe("netShortAllowance", () => {
  it("is a fraction of the insurance fund, so the buffer sizes the risk", () => {
    expect(netShortAllowance(1_000_000n * USD, 2_000n)).toBe(200_000n * USD);
  });

  it("is zero when the insurance fund is empty", () => {
    expect(netShortAllowance(0n, 2_000n)).toBe(0n);
  });
});

describe("driftExcess", () => {
  it("is zero while the book is net long", () => {
    expect(driftExcess(book(1_000n * USD, 500n * USD), 100n * USD)).toBe(0n);
  });

  it("is zero while net short stays inside the allowance", () => {
    expect(driftExcess(book(500n * USD, 550n * USD), 100n * USD)).toBe(0n);
  });

  it("is the amount past the allowance once drift exceeds it", () => {
    expect(driftExcess(book(500n * USD, 700n * USD), 100n * USD)).toBe(100n * USD);
  });
});

describe("assessDrift", () => {
  it("reports 'within' when there is no excess, clearing any timer", () => {
    expect(assessDrift(book(1_000n * USD, 500n * USD), 100n * USD, T0, later(GRACE * 2), GRACE))
      .toEqual({ kind: "within" });
  });

  it("escalates funding first rather than closing anyone immediately", () => {
    const s = assessDrift(book(500n * USD, 700n * USD), 100n * USD, null, T0, GRACE);
    expect(s.kind).toBe("escalating");
  });

  it("still only escalates while inside the grace period", () => {
    const s = assessDrift(book(500n * USD, 700n * USD), 100n * USD, T0, later(GRACE - 1), GRACE);
    expect(s.kind).toBe("escalating");
  });

  it("moves to reducing only once drift has persisted past the grace period", () => {
    const s = assessDrift(book(500n * USD, 700n * USD), 100n * USD, T0, later(GRACE + 1), GRACE);
    expect(s.kind).toBe("reducing");
    if (s.kind === "reducing") expect(s.excess).toBe(100n * USD);
  });
});

describe("selectForceCloses", () => {
  it("reduces only as far as needed to get back inside the allowance", () => {
    const shorts = [
      short("a", 300n * USD, 15n * USD),
      short("b", 300n * USD, 150n * USD),
      short("c", 300n * USD, 300n * USD),
    ];
    const picked = selectForceCloses(shorts, 250n * USD, 90n * PRICE);
    expect(picked.length).toBe(1);
  });

  it("picks the most profitable and most levered shorts first", () => {
    const shorts = [
      short("modest", 300n * USD, 300n * USD),
      short("levered", 300n * USD, 15n * USD),
    ];
    expect(selectForceCloses(shorts, 100n * USD, 90n * PRICE)[0]!.id).toBe("levered");
  });

  it("selects nothing when there is no excess", () => {
    expect(selectForceCloses([short("a", 300n * USD, 15n * USD)], 0n, 90n * PRICE)).toEqual([]);
  });

  it("falls back to closing losing shorts when profitable ones cannot cover the excess", () => {
    const shorts = [short("losing", 300n * USD, 300n * USD)];
    expect(selectForceCloses(shorts, 1_000n * USD, 110n * PRICE).map((p) => p.id)).toEqual(["losing"]);
  });
});

describe("queueRank", () => {
  it("gives every short its visible position in the deleveraging queue, 1-indexed", () => {
    const shorts = [short("modest", 300n * USD, 300n * USD), short("levered", 300n * USD, 15n * USD)];
    const ranks = queueRank(shorts, 90n * PRICE);
    expect(ranks.get("levered")).toBe(1);
    expect(ranks.get("modest")).toBe(2);
  });
});
