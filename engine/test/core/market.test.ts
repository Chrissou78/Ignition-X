import { describe, it, expect } from "vitest";
import { USD } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import { haircutDepth, tierForDepth, effectiveMaxLeverage, maxPositionNotional } from "../../src/core/market.js";
import type { DepthSample } from "../../src/core/market.js";

const M = (n: number) => BigInt(n) * 1_000_000n * USD;

function sample(depth: bigint, hoursAgo: number): DepthSample {
  return { depthUsd: depth, at: new Date(Date.parse("2026-09-18T12:00:00Z") - hoursAgo * 3_600_000) };
}
const NOW = new Date("2026-09-18T12:00:00Z");

describe("haircutDepth", () => {
  it("shrinks measured depth to model exit liquidity under stress", () => {
    expect(haircutDepth(M(10), 3_000n)).toBe(M(7));
  });
});

describe("tierForDepth", () => {
  it("gives 20x only at 5M depth or deeper", () => {
    expect(tierForDepth(M(5))).toBe(20n);
    expect(tierForDepth(M(6))).toBe(20n);
  });

  it("gives 10x between 1M and 5M", () => {
    expect(tierForDepth(M(1))).toBe(10n);
    expect(tierForDepth(M(4))).toBe(10n);
  });

  it("gives 5x between 250k and 1M", () => {
    expect(tierForDepth(250_000n * USD)).toBe(5n);
  });

  it("refuses to list a market thinner than 250k", () => {
    expect(tierForDepth(249_999n * USD)).toBeNull();
  });
});

describe("effectiveMaxLeverage", () => {
  it("upgrades only when the deeper reading held for a full 24h", () => {
    const sustained = [sample(M(6), 0), sample(M(6), 12), sample(M(6), 25)];
    expect(effectiveMaxLeverage(10n, sustained, NOW, 0n)).toBe(20n);
  });

  it("refuses an upgrade when depth dipped inside the window", () => {
    const spiky = [sample(M(6), 0), sample(M(2), 6), sample(M(6), 25)];
    expect(effectiveMaxLeverage(10n, spiky, NOW, 0n)).toBe(10n);
  });

  it("ignores a dip that falls outside the window entirely", () => {
    // The distinguishing case. Both tests above use the SAME value for the
    // 25h-ago sample, so neither can tell a correctly-bounded window from one
    // that leaks the first reading past the cutoff. Here the stale reading is
    // low: if it participates, the upgrade is wrongly refused.
    const stale = [sample(M(6), 0), sample(M(6), 12), sample(M(2), 25)];
    expect(effectiveMaxLeverage(10n, stale, NOW, 0n)).toBe(20n);
  });

  it("downgrades immediately on the latest reading, with no waiting period", () => {
    const dropped = [sample(M(2), 0), sample(M(6), 6), sample(M(6), 25)];
    expect(effectiveMaxLeverage(20n, dropped, NOW, 0n)).toBe(10n);
  });

  it("delists immediately when depth falls under the floor", () => {
    expect(effectiveMaxLeverage(10n, [sample(100_000n * USD, 0)], NOW, 0n)).toBeNull();
  });

  it("applies the stress haircut before tiering, so a 5M market at 30% haircut is not 20x", () => {
    expect(effectiveMaxLeverage(null, [sample(M(5), 0)], NOW, 3_000n)).toBe(10n);
  });

  it("returns the current tier unchanged when there are no samples at all", () => {
    expect(effectiveMaxLeverage(10n, [], NOW, 0n)).toBe(10n);
  });
});

describe("maxPositionNotional", () => {
  it("is the depth a permitted liquidation impact buys, not an arbitrary fraction", () => {
    // 0.5% of 5M depth-to-1% = 2.5M
    expect(maxPositionNotional(M(5), DEFAULT_MARKET_PARAMS.impactBps)).toBe(2_500_000n * USD);
  });
});
