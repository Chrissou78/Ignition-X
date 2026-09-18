import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS, mulDiv, mulDivUp, applyBps, applyBpsUp, minBig, maxBig, absBig } from "../../src/core/money.js";

describe("scales", () => {
  it("declares USDC-native, price and bps scales", () => {
    expect(USD).toBe(1_000_000n);
    expect(PRICE).toBe(100_000_000n);
    expect(BPS).toBe(10_000n);
  });
});

describe("mulDiv", () => {
  it("computes a*b/d exactly when divisible", () => {
    expect(mulDiv(100n, 3n, 2n)).toBe(150n);
  });

  it("truncates toward zero for positive results", () => {
    expect(mulDiv(10n, 1n, 3n)).toBe(3n);
  });

  it("truncates toward zero for negative results, so rounding is symmetric", () => {
    expect(mulDiv(-10n, 1n, 3n)).toBe(-3n);
  });

  it("does not overflow on large intermediate products", () => {
    const big = 10n ** 30n;
    expect(mulDiv(big, big, big)).toBe(big);
  });

  it("throws on division by zero rather than returning a silent value", () => {
    expect(() => mulDiv(1n, 1n, 0n)).toThrow(/division by zero/i);
  });
});

describe("mulDivUp", () => {
  it("rounds a positive remainder away from zero", () => {
    expect(mulDivUp(10n, 1n, 3n)).toBe(4n);
  });

  it("is exact when divisible", () => {
    expect(mulDivUp(9n, 1n, 3n)).toBe(3n);
  });

  it("rounds a negative result away from zero too, so a charge is never softened by sign", () => {
    expect(mulDivUp(-10n, 1n, 3n)).toBe(-4n);
  });
});

describe("applyBps", () => {
  it("takes 5% of an amount, rounding down (credit to trader)", () => {
    expect(applyBps(1_000_000n, 500n)).toBe(50_000n);
  });

  it("rounds a credit down", () => {
    expect(applyBps(1n, 500n)).toBe(0n);
  });
});

describe("applyBpsUp", () => {
  it("rounds a charge up so the system never loses value to rounding", () => {
    expect(applyBpsUp(1n, 500n)).toBe(1n);
  });
});

describe("helpers", () => {
  it("minBig, maxBig and absBig operate on bigints", () => {
    expect(minBig(3n, 5n)).toBe(3n);
    expect(maxBig(3n, 5n)).toBe(5n);
    expect(absBig(-7n)).toBe(7n);
  });
});
