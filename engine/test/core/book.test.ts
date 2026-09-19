import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import type { Position, BookState } from "../../src/core/types.js";
import { buildBook, matchedOi, netExposure, canOpenShort, shortCapacity } from "../../src/core/book.js";

function pos(side: "long" | "short", notionalUsd: bigint, id: string): Position {
  return {
    id, accountId: "a", marketId: "SOL", side,
    collateral: notionalUsd / 20n,
    notional: notionalUsd,
    entryPrice: 100n * PRICE,
    fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
  };
}

const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });

describe("buildBook", () => {
  it("sums long and short open interest at the CURRENT mark, not at entry", () => {
    const b = buildBook("SOL", [pos("long", 1_000n * USD, "1"), pos("short", 400n * USD, "2")], 110n * PRICE);
    expect(b.longOi).toBe(1_100n * USD);
    expect(b.shortOi).toBe(440n * USD);
  });

  it("ignores positions belonging to other markets", () => {
    const other = { ...pos("long", 999n * USD, "x"), marketId: "ETH" };
    const b = buildBook("SOL", [pos("long", 1_000n * USD, "1"), other], 100n * PRICE);
    expect(b.longOi).toBe(1_000n * USD);
  });

  it("is empty on both sides when there are no positions", () => {
    expect(buildBook("SOL", [], 100n * PRICE)).toEqual({ marketId: "SOL", longOi: 0n, shortOi: 0n });
  });
});

describe("matchedOi", () => {
  it("is the smaller side — the portion that needs no capital at all", () => {
    expect(matchedOi(book(1_000_000n * USD, 700_000n * USD))).toBe(700_000n * USD);
  });

  it("is zero when one side is empty", () => {
    expect(matchedOi(book(1_000_000n * USD, 0n))).toBe(0n);
  });
});

describe("netExposure", () => {
  it("is the residual the fund actually has to hedge", () => {
    expect(netExposure(book(1_000_000n * USD, 700_000n * USD))).toBe(300_000n * USD);
  });

  it("is signed, and goes negative when the book has drifted net short", () => {
    expect(netExposure(book(200_000n * USD, 500_000n * USD))).toBe(-300_000n * USD);
  });
});

describe("shortCapacity", () => {
  it("is how much short can still be opened before the cap binds", () => {
    expect(shortCapacity(book(1_000n * USD, 700n * USD))).toBe(300n * USD);
  });

  it("is zero, never negative, once the book has drifted net short", () => {
    expect(shortCapacity(book(200n * USD, 500n * USD))).toBe(0n);
  });
});

describe("canOpenShort", () => {
  it("allows a short that stays within open long interest", () => {
    expect(canOpenShort(book(1_000n * USD, 700n * USD), 300n * USD)).toBe(true);
  });

  it("refuses a short that would take short OI past long OI", () => {
    expect(canOpenShort(book(1_000n * USD, 700n * USD), 301n * USD)).toBe(false);
  });

  it("refuses any short at all when there is no long interest to match", () => {
    expect(canOpenShort(book(0n, 0n), 1n)).toBe(false);
  });

  it("refuses a short while the book has already drifted net short", () => {
    expect(canOpenShort(book(200n * USD, 500n * USD), 1n)).toBe(false);
  });
});
