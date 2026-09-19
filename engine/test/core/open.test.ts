import { describe, it, expect } from "vitest";
import { USD } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Market } from "../../src/core/market.js";
import type { BookState } from "../../src/core/types.js";
import { validateOpen } from "../../src/core/open.js";

const DEPTH = 5_000_000n * USD;          // supports 20x, max position 2.5M at 0.5% impact
const MIN_COLLATERAL = 10n * USD;

function market(over: Partial<Market> = {}): Market {
  return {
    id: "SOL",
    params: DEFAULT_MARKET_PARAMS,
    currentMaxLeverage: 20n,
    lastFundingAt: new Date("2026-09-18T11:00:00Z"),
    ...over,
  };
}
const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });

const req = (over: Partial<Parameters<typeof validateOpen>[0]> = {}) => ({
  marketId: "SOL", side: "long" as const,
  collateral: 500n * USD, notional: 10_000n * USD,
  ...over,
});

describe("validateOpen", () => {
  it("accepts a 20x long inside every limit", () => {
    expect(validateOpen(req(), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL))
      .toEqual({ ok: true });
  });

  it("refuses a market that is not listed", () => {
    const d = validateOpen(req(), market({ currentMaxLeverage: null }), book(0n, 0n), DEPTH, false, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "market_not_listed" });
  });

  it("refuses while the market is halted on a wide confidence band", () => {
    const d = validateOpen(req(), market(), book(0n, 0n), DEPTH, true, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "market_halted" });
  });

  it("refuses leverage above the market's measured tier", () => {
    const d = validateOpen(req({ collateral: 400n * USD }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "leverage_too_high" });
  });

  it("accepts leverage exactly at the tier", () => {
    expect(validateOpen(req({ collateral: 500n * USD, notional: 10_000n * USD }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL))
      .toEqual({ ok: true });
  });

  it("refuses a position larger than a liquidation could exit without moving the price too far", () => {
    const d = validateOpen(
      req({ collateral: 200_000n * USD, notional: 3_000_000n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "position_too_large" });
  });

  it("refuses a short that would take short OI past long OI", () => {
    const d = validateOpen(
      req({ side: "short", collateral: 500n * USD, notional: 10_000n * USD }),
      market(), book(5_000n * USD, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "short_capacity_exhausted" });
  });

  it("accepts a short that stays inside open long interest", () => {
    expect(validateOpen(
      req({ side: "short" }), market(), book(50_000n * USD, 0n), DEPTH, false, MIN_COLLATERAL,
    )).toEqual({ ok: true });
  });

  it("refuses any short at all when there is no long interest to match", () => {
    const d = validateOpen(req({ side: "short" }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "short_capacity_exhausted" });
  });

  it("refuses dust collateral, which cannot be liquidated economically", () => {
    const d = validateOpen(
      req({ collateral: 1n * USD, notional: 20n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "collateral_too_small" });
  });

  it("checks listing before anything else, so an unlisted market reports the real reason", () => {
    const d = validateOpen(
      req({ collateral: 1n, notional: 10_000_000n * USD }),
      market({ currentMaxLeverage: null }), book(0n, 0n), DEPTH, true, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "market_not_listed" });
  });
});
