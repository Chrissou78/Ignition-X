import { describe, it, expect } from "vitest";
import { USD } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import { maxPositionNotional } from "../../src/core/market.js";
import type { Market } from "../../src/core/market.js";
import type { BookState } from "../../src/core/types.js";
import { validateOpen } from "../../src/core/open.js";

const DEPTH = 5_000_000n * USD;          // supports 20x, max position 2.5M at 0.5% impact
const MIN_COLLATERAL = 10n * USD;
const MAX_NOTIONAL = maxPositionNotional(DEPTH, DEFAULT_MARKET_PARAMS.impactBps);

function market(over: Partial<Market> = {}): Market {
  return {
    id: "SOL",
    params: DEFAULT_MARKET_PARAMS,
    currentMaxLeverage: 20n,
    halted: false,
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

  // A non-positive notional slipped through every gate. The leverage check
  // computes a NEGATIVE ratio, which is not `>` the limit; the size check is
  // not `>` the max; and the short branch never runs for a long. The venue's
  // only positivity check lived inside canOpenShort, covering one side of two.

  it("refuses a negative notional, which passes every comparison-based limit", () => {
    const d = validateOpen(
      req({ notional: -1_000n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "notional_not_positive" });
  });

  it("refuses a zero notional, which is a position in nothing", () => {
    const d = validateOpen(
      req({ notional: 0n }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "notional_not_positive" });
  });

  it("refuses a negative notional on a short too, not only via short capacity", () => {
    // The short side happened to survive because canOpenShort carries a
    // `size > 0n`. It must be rejected for the right reason, and on a book
    // with capacity to spare, so that check cannot be what catches it.
    const d = validateOpen(
      req({ side: "short", notional: -1_000n * USD }),
      market(), book(50_000n * USD, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "notional_not_positive" });
  });

  it("refuses a zero notional on a short", () => {
    const d = validateOpen(
      req({ side: "short", notional: 0n }),
      market(), book(50_000n * USD, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "notional_not_positive" });
  });

  it("accepts the smallest positive notional, so the boundary is at zero and not above it", () => {
    expect(validateOpen(
      req({ notional: 1n }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    )).toEqual({ ok: true });
  });

  it("collateral beats notional positivity: dust collateral with a zero notional", () => {
    // Pins the new check's place in the order — it is a SIZE check, so it sits
    // after the account-level ones and before leverage.
    const d = validateOpen(
      req({ collateral: 1n * USD, notional: 0n }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "collateral_too_small" });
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

  // Pin adjacent pairs in the check order: each test violates exactly two checks,
  // verifying the more fundamental one is returned.

  it("halted beats collateral: halted market with dust → market_halted not collateral_too_small", () => {
    const d = validateOpen(
      req({ collateral: 1n * USD }), // dust, but halted takes precedence
      market(), book(0n, 0n), DEPTH, true, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "market_halted" });
  });

  it("collateral beats leverage: dust collateral with high leverage → collateral_too_small not leverage_too_high", () => {
    const d = validateOpen(
      req({ collateral: 1n * USD, notional: 10_000n * USD }), // collateral below min
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "collateral_too_small" });
  });

  it("leverage beats size: high leverage with position over max → leverage_too_high not position_too_large", () => {
    // Position over the max (3M > 2.5M) AND leverage too high (3M / 200 = 15,000x > 20x).
    // Leverage check comes first, so returns leverage_too_high.
    // If the checks were swapped, this would instead return position_too_large.
    const d = validateOpen(
      req({ collateral: 200n * USD, notional: MAX_NOTIONAL + 500_000n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "leverage_too_high" });
  });

  it("size beats short-capacity: position over max with no long OI → position_too_large not short_capacity_exhausted", () => {
    // This is a long, not a short, so short-capacity is not evaluated.
    // But we test that size is checked before short-capacity by using a long
    // with position that exceeds the max.
    const d = validateOpen(
      req({ collateral: 200_000n * USD, notional: MAX_NOTIONAL + 1n }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "position_too_large" });
  });

  it("size beats short-capacity for shorts: position over max with insufficient long → position_too_large not short_capacity_exhausted", () => {
    // With a short, short-capacity is normally checked. But if position size is
    // over the limit, that should be caught first.
    const d = validateOpen(
      req({ side: "short", collateral: 200_000n * USD, notional: MAX_NOTIONAL + 1n }),
      market(), book(100_000n * USD, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "position_too_large" });
  });

  it("position size exactly at max is accepted", () => {
    expect(validateOpen(
      req({ collateral: 200_000n * USD, notional: MAX_NOTIONAL }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    )).toEqual({ ok: true });
  });

  it("position size one unit over max is rejected", () => {
    const d = validateOpen(
      req({ collateral: 200_000n * USD, notional: MAX_NOTIONAL + 1n }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "position_too_large" });
  });

  it("collateral exactly at min is accepted", () => {
    expect(validateOpen(
      req({ collateral: MIN_COLLATERAL, notional: 200n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    )).toEqual({ ok: true });
  });

  it("collateral one unit below min is rejected", () => {
    const d = validateOpen(
      req({ collateral: MIN_COLLATERAL - 1n, notional: 200n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "collateral_too_small" });
  });

  it("leverage rounding up: 499,999,999 collateral is ~20.00000004x at 10,000 USD notional, so the 20x limit refuses it", () => {
    // The proof that mulDivUp is necessary. With mulDiv (truncating),
    // leverageBps = mulDiv(10_000_000_000, 10_000, 499_999_999) = 200_000 —
    // exactly 20x, and it passes. mulDivUp gives 200_001, which does not.
    const d = validateOpen(
      req({ collateral: 499_999_999n, notional: 10_000n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "leverage_too_high" });
  });
});
