import { describe, it, expect, vi } from "vitest";
import { PRICE } from "../../src/core/money.js";
import {
  normalisePythPrice, confidenceBps, shouldHalt,
  attachStreamHandlers, type PriceStream, type PriceUpdate,
} from "../../src/price/pyth.js";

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

  it("rounds a band that does not divide evenly UP, not down", () => {
    // normalisePythPrice goes to the trouble of rounding the band up so the
    // error is on the side of halting; truncating here hands that back. A 0.015
    // band on a 100.00 price is 1.5 bps: truncating reports 1, which is a full
    // 1% of the default 100 bps breaker given away at every print.
    expect(confidenceBps(update(100n * PRICE, 1_500_000n))).toBe(2n);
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

  it("halts on a band that only exceeds the threshold once rounded up", () => {
    // 1.5 bps against a 1 bps breaker. Truncated to 1 it is not greater than
    // the threshold and the market keeps liquidating on a print Pyth is less
    // sure about than the breaker permits.
    expect(shouldHalt(update(100n * PRICE, 1_500_000n), 1n)).toBe(true);
  });
});

describe("attachStreamHandlers", () => {
  const stream = (): PriceStream => ({ onmessage: null, onerror: null });
  const byFeed = new Map([["abc", "SOL"]]);

  it("delivers a parsed entry, with the band rounded up", () => {
    const seen: PriceUpdate[] = [];
    const s = stream();
    attachStreamHandlers(s, byFeed, (u) => seen.push(u));

    s.onmessage!({
      data: JSON.stringify({
        parsed: [{
          id: "0xABC",
          price: { price: "123456789", conf: "123456789", expo: -9, publish_time: 1_758_196_800 },
        }],
      }),
    } as MessageEvent);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.marketId).toBe("SOL");
    expect(seen[0]!.price).toBe(12_345_678n);      // truncated
    expect(seen[0]!.confidence).toBe(12_345_679n); // rounded up
  });

  it("logs a stream error rather than reconnecting in silence", () => {
    // A dropped connection presents as no more updates, which is exactly what a
    // quiet market looks like — while the engine has stopped liquidating. With
    // onerror unset there is nothing anywhere to tell the two apart.
    const s = stream();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      attachStreamHandlers(s, byFeed, () => {});
      expect(typeof s.onerror).toBe("function");

      s.onerror!({ type: "error", message: "connection reset by peer" });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0]![0])).toMatch(/stream error/i);
    } finally {
      spy.mockRestore();
    }
  });
});
