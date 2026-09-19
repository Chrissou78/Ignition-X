import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position, BookState } from "../../src/core/types.js";
import { borrowedPrincipal, borrowCharge, skewRateBps, accrueFunding } from "../../src/core/funding.js";

function pos(side: "long" | "short", notionalUsd: bigint, collateralUsd: bigint, id: string): Position {
  return {
    id, accountId: "a" + id, marketId: "SOL", side,
    collateral: collateralUsd, notional: notionalUsd,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
  };
}
const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });
const MARK = 100n * PRICE;

describe("borrowedPrincipal", () => {
  it("is notional minus the collateral the trader actually posted", () => {
    expect(borrowedPrincipal(pos("long", 10_000n * USD, 500n * USD, "1"))).toBe(9_500n * USD);
  });

  it("is zero, not negative, on an over-collateralised position", () => {
    expect(borrowedPrincipal(pos("long", 1_000n * USD, 5_000n * USD, "1"))).toBe(0n);
  });
});

describe("borrowCharge", () => {
  it("charges the hourly rate on borrowed principal only", () => {
    // 1 bp of 9,500 = 0.95 USDC per hour
    expect(borrowCharge(pos("long", 10_000n * USD, 500n * USD, "1"), 1n, 1n)).toBe(950_000n);
  });

  it("scales linearly with elapsed hours", () => {
    expect(borrowCharge(pos("long", 10_000n * USD, 500n * USD, "1"), 1n, 24n)).toBe(22_800_000n);
  });

  it("rounds a charge up, never down", () => {
    expect(borrowCharge(pos("long", 3n, 0n, "1"), 1n, 1n)).toBe(1n);
  });
});

describe("skewRateBps", () => {
  it("is zero on a perfectly balanced book", () => {
    expect(skewRateBps(book(1_000n * USD, 1_000n * USD), 100n, 50n, false, 5n)).toBe(0n);
  });

  it("is positive when the book is net long, so longs pay", () => {
    expect(skewRateBps(book(1_000n * USD, 0n), 100n, 50n, false, 5n)).toBeGreaterThan(0n);
  });

  it("is negative when the book is net short, so shorts pay", () => {
    expect(skewRateBps(book(0n, 1_000n * USD), 100n, 50n, false, 5n)).toBeLessThan(0n);
  });

  it("is clamped to the configured ceiling", () => {
    expect(skewRateBps(book(1_000n * USD, 0n), 100_000n, 50n, false, 5n)).toBe(50n);
  });

  it("escalates the short-side rate past the drift allowance", () => {
    const normal = skewRateBps(book(0n, 1_000n * USD), 10n, 500n, false, 5n);
    const escalated = skewRateBps(book(0n, 1_000n * USD), 10n, 500n, true, 5n);
    expect(escalated).toBeLessThan(normal);
  });

  it("is zero on an empty book rather than dividing by zero", () => {
    expect(skewRateBps(book(0n, 0n), 100n, 50n, false, 5n)).toBe(0n);
  });
});

describe("accrueFunding", () => {
  const params = { ...DEFAULT_MARKET_PARAMS, borrowRateBpsPerHour: 1n, skewSlope: 100n, maxSkewBps: 50n };

  it("charges borrow to both sides and books it as revenue", () => {
    const ps = [pos("long", 10_000n * USD, 500n * USD, "1"), pos("short", 10_000n * USD, 500n * USD, "2")];
    const r = accrueFunding(ps, book(10_000n * USD, 10_000n * USD), MARK, params, 1n, false);
    expect(r.totalBorrowRevenue).toBe(1_900_000n); // 0.95 each
    expect(r.perPosition.get("1")).toBe(950_000n);
    expect(r.perPosition.get("2")).toBe(950_000n);
  });

  it("transfers skew from the heavy side to the light side, and the platform takes none of it", () => {
    const ps = [pos("long", 20_000n * USD, 1_000n * USD, "1"), pos("short", 10_000n * USD, 500n * USD, "2")];
    const r = accrueFunding(ps, book(20_000n * USD, 10_000n * USD), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);
    const longOwes = r.perPosition.get("1")!;
    const shortOwes = r.perPosition.get("2")!;
    expect(longOwes).toBeGreaterThan(0n);
    expect(shortOwes).toBeLessThan(0n);
    // Everything the long pays reaches the short or the insurance fund; nothing is revenue.
    expect(longOwes + shortOwes).toBe(r.toInsuranceFund);
    expect(r.totalBorrowRevenue).toBe(0n);
  });

  it("routes skew to the insurance fund when the light side is empty", () => {
    // A 100% long book is exactly when the skew most needs to bite, and exactly
    // when there is no counterparty to receive it.
    const ps = [pos("long", 20_000n * USD, 1_000n * USD, "1")];
    const r = accrueFunding(ps, book(20_000n * USD, 0n), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);
    expect(r.perPosition.get("1")).toBeGreaterThan(0n);
    expect(r.toInsuranceFund).toBe(r.perPosition.get("1"));
  });

  it("distributes the skew credit pro-rata by notional across the light side", () => {
    const ps = [
      pos("long", 30_000n * USD, 1_500n * USD, "1"),
      pos("short", 10_000n * USD, 500n * USD, "2"),
      pos("short", 5_000n * USD, 250n * USD, "3"),
    ];
    const r = accrueFunding(ps, book(30_000n * USD, 15_000n * USD), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);

    // Exact values, not an inequality. The old bound here was
    // `two <= three * 2n + 1n`, which an equal split (49.5 each) satisfies
    // just as happily as a correct 2:1 one — it constrained the ratio from
    // one side only and said nothing about the magnitudes.
    //
    // Book is 30,000 long against 15,000 short: imbalance 3,333 bps, times a
    // slope of 100 gives a 33 bps hourly rate, inside the 50 bps ceiling.
    expect(r.perPosition.get("1")).toBe(99_000_000n);  // 33 bps of 30,000
    expect(-r.perPosition.get("2")!).toBe(66_000_000n); // 10,000 / 15,000 of it
    expect(-r.perPosition.get("3")!).toBe(33_000_000n); //  5,000 / 15,000 of it
    expect(r.toInsuranceFund).toBe(0n);                 // nothing left over here
    expect(r.totalBorrowRevenue).toBe(0n);
  });

  it("leaves the pro-rata truncation remainder with the insurance fund, never with the platform", () => {
    // Shares that do not divide evenly. 12,000 of short receiving a 108.00
    // payment splits 7:5, and neither share is exact — the wei that falls out
    // has to go somewhere, and revenue is the one place it must not go.
    const ps = [
      pos("long", 30_000n * USD, 1_500n * USD, "1"),
      pos("short", 7_000n * USD, 350n * USD, "2"),
      pos("short", 5_000n * USD, 250n * USD, "3"),
    ];
    const r = accrueFunding(ps, book(30_000n * USD, 12_000n * USD), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);

    const paid = r.perPosition.get("1")!;
    const two = -r.perPosition.get("2")!;
    const three = -r.perPosition.get("3")!;
    expect(paid).toBe(126_000_000n);  // 42 bps of 30,000
    expect(two).toBe(73_500_000n);
    expect(three).toBe(52_500_000n);
    expect(paid - two - three).toBe(r.toInsuranceFund);
    expect(r.totalBorrowRevenue).toBe(0n);
  });

  it("collects from EVERY payer on the heavy side, not just the first", () => {
    // No other test puts more than one position on the paying side, so the
    // accumulation loop has never run twice: `collected = owed` in place of
    // `collected += owed` would ship green, and the light side would be paid
    // only the last payer's contribution.
    const ps = [
      pos("long", 20_000n * USD, 1_000n * USD, "1"),
      pos("long", 10_000n * USD, 500n * USD, "2"),
      pos("short", 5_000n * USD, 250n * USD, "3"),
    ];
    const r = accrueFunding(ps, book(30_000n * USD, 5_000n * USD), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);

    // Imbalance is 7,142 bps, so the 50 bps ceiling binds.
    expect(r.perPosition.get("1")).toBe(100_000_000n);
    expect(r.perPosition.get("2")).toBe(50_000_000n);
    // The sole receiver gets BOTH payers' contributions, not one of them.
    expect(-r.perPosition.get("3")!).toBe(150_000_000n);
    expect(r.toInsuranceFund).toBe(0n);
  });

  it("applies the escalated rate when a drifting book is run through", () => {
    // Escalation has only ever been exercised by calling skewRateBps directly.
    // This runs the same book through accrueFunding, which is the path the tick
    // actually takes, and asserts the charge that reaches the position.
    const escalating = { ...params, borrowRateBpsPerHour: 0n, skewSlope: 10n, maxSkewBps: 500n, skewEscalationFactor: 5n };
    const ps = [
      pos("long", 5_000n * USD, 250n * USD, "1"),
      pos("short", 20_000n * USD, 1_000n * USD, "2"),
    ];
    const b = book(5_000n * USD, 20_000n * USD);

    // Imbalance −6,000 bps at a slope of 10 is −6 bps/h; escalated, −30.
    const calm = accrueFunding(ps, b, MARK, escalating, 1n, false);
    const drifting = accrueFunding(ps, b, MARK, escalating, 1n, true);

    expect(calm.perPosition.get("2")).toBe(12_000_000n);
    expect(drifting.perPosition.get("2")).toBe(60_000_000n);
    expect(drifting.perPosition.get("2")).toBe(calm.perPosition.get("2")! * 5n);
    // And the long on the light side is paid the escalated amount, in full.
    expect(-drifting.perPosition.get("1")!).toBe(60_000_000n);
  });

  it("accrues nothing at all when no time has elapsed", () => {
    const ps = [pos("long", 10_000n * USD, 500n * USD, "1")];
    const r = accrueFunding(ps, book(10_000n * USD, 0n), MARK, params, 0n, false);
    expect(r.perPosition.get("1") ?? 0n).toBe(0n);
    expect(r.totalBorrowRevenue).toBe(0n);
  });
});
