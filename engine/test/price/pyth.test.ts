import { describe, it, expect } from "vitest";
import { PRICE } from "../../src/core/money.js";
import { normalisePythPrice, confidenceBps, shouldHalt } from "../../src/price/pyth.js";

const update = (price: bigint, confidence: bigint) => ({
  marketId: "SOL", price, confidence, publishedAt: new Date("2026-09-18T12:00:00Z"),
});

describe("normalisePythPrice", () => {
  it("scales a Pyth -8 exponent feed to the engine's 8dp price scale unchanged", () => {
    expect(normalisePythPrice("14523000000", -8)).toBe(14_523_000_000n);
  });

  it("scales up from a coarser exponent", () => {
    expect(normalisePythPrice("14523", -2)).toBe(145n * PRICE + 23n * PRICE / 100n);
  });

  it("scales down from a finer exponent without losing the integer part", () => {
    expect(normalisePythPrice("14523000000000", -11)).toBe(14_523_000_000n);
  });

  it("rejects a positive exponent, which no supported feed uses", () => {
    expect(() => normalisePythPrice("145", 2)).toThrow(/exponent/i);
  });

  it("defaults to rounding down, truncating a feed finer than 8dp that doesn't divide evenly", () => {
    // 123456789 * 1e-9 = 0.123456789, which at 8dp truncates to 0.12345678.
    expect(normalisePythPrice("123456789", -9)).toBe(12_345_678n);
  });

  it("rounds the same mantissa up when asked, for the confidence band", () => {
    expect(normalisePythPrice("123456789", -9, "up")).toBe(12_345_679n);
  });
});

describe("confidenceBps", () => {
  it("expresses the confidence band as bps of price", () => {
    // 1.00 band on a 100.00 price = 100 bps
    expect(confidenceBps(update(100n * PRICE, 1n * PRICE))).toBe(100n);
  });

  it("is zero on a zero band", () => {
    expect(confidenceBps(update(100n * PRICE, 0n))).toBe(0n);
  });

  it("treats a non-positive price as maximally uncertain rather than dividing by zero", () => {
    expect(confidenceBps(update(0n, 1n * PRICE))).toBe(10_000n);
  });
});

describe("shouldHalt", () => {
  it("does not halt inside the breaker threshold", () => {
    expect(shouldHalt(update(100n * PRICE, PRICE / 2n), 100n)).toBe(false);
  });

  it("halts once the band widens past the threshold", () => {
    expect(shouldHalt(update(100n * PRICE, 2n * PRICE), 100n)).toBe(true);
  });

  it("halts on a zero or negative price, which is never a tradeable print", () => {
    expect(shouldHalt(update(0n, 0n), 100n)).toBe(true);
  });
});
