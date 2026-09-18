import { describe, it, expect } from "vitest";
import { USD } from "../../src/core/money.js";
import { toDbAmount, fromDbAmount } from "../../src/db/repositories.js";

describe("amount round-tripping", () => {
  it("sends bigints to Postgres as strings so JS precision survives", () => {
    expect(toDbAmount(10_000n * USD)).toBe("10000000000");
  });

  it("round-trips a value larger than Number.MAX_SAFE_INTEGER without loss", () => {
    const huge = 123_456_789_012_345_678_901_234_567_890n;
    expect(fromDbAmount(toDbAmount(huge))).toBe(huge);
  });

  it("round-trips negative amounts, which funding accruals produce", () => {
    expect(fromDbAmount(toDbAmount(-42n))).toBe(-42n);
  });

  it("parses a numeric that Postgres returned with a trailing .0", () => {
    expect(fromDbAmount("1000.0")).toBe(1000n);
  });

  it("throws on a value that is not an integer amount rather than truncating silently", () => {
    expect(() => fromDbAmount("1000.5")).toThrow(/integer/i);
  });
});
