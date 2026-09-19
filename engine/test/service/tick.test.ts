import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import { equity, maintenanceMargin } from "../../src/core/position.js";
import { evaluateLadder } from "../../src/core/liquidation.js";
import type { Position } from "../../src/core/types.js";
import type { PerpRepositories, TickEffects } from "../../src/db/repositories.js";
import { runTick } from "../../src/service/tick.js";

const NOW = new Date("2026-09-18T12:00:00Z");

// Collateral tracks notional at 20x. A fixed default would silently make a
// large-notional position 2000x levered and liquidate it inside tests that are
// meant to be about something else entirely.
function pos(over: Partial<Position> & { id: string }): Position {
  const notional = over.notional ?? 10_000n * USD;
  return {
    accountId: "a", marketId: "SOL", side: "long",
    collateral: notional / 20n,
    notional,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T11:00:00Z"),
    ...over,
  };
}

const LAST_FUNDING = new Date("2026-09-18T10:30:00Z");

function fakeRepos(
  positions: Position[],
  insurance = 1_000_000n * USD,
  lastFundingAt = LAST_FUNDING,
  halted = false,
) {
  const applied: TickEffects[] = [];
  const haltWrites: boolean[] = [];
  const repos: PerpRepositories = {
    loadOpenPositions: async () => positions,
    loadMarket: async () => ({
      id: "SOL", params: DEFAULT_MARKET_PARAMS, currentMaxLeverage: 20n, halted, lastFundingAt,
    }),
    loadDepthSamples: async () => [],
    loadDriftSince: async () => null,
    setHalted: async (_id, h) => { haltWrites.push(h); },
    insuranceBalance: async () => insurance,
    applyTick: async (t) => { applied.push(t); },
  };
  return { repos, applied, haltWrites };
}

const update = (price: bigint, confidence = 0n) => ({
  marketId: "SOL", price, confidence, publishedAt: NOW,
});

describe("runTick", () => {
  it("halts without applying anything when the confidence band is too wide", async () => {
    const { repos, applied } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(100n * PRICE, 5n * PRICE), repos, NOW);
    expect(r.halted).toBe(true);
    expect(r.effects).toBeNull();
    expect(applied).toHaveLength(0);
  });

  it("persists the halt, so whatever serves an open request can see it", async () => {
    // The tick returns { halted: true } to main.ts, which drops it on the
    // floor. Pausing liquidations is only half of what a wide band is supposed
    // to do; the other half is refusing new positions, and validateOpen takes
    // that as an argument it has no way to obtain unless the halt is written
    // down. A boolean that lives for the length of one function call cannot be
    // read by a different process.
    const { repos, haltWrites } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(100n * PRICE, 5n * PRICE), repos, NOW);
    expect(r.halted).toBe(true);
    expect(haltWrites).toEqual([true]);
  });

  it("clears the halt once the band narrows again", async () => {
    const { repos, haltWrites } = fakeRepos(
      [pos({ id: "1" })], 1_000_000n * USD, LAST_FUNDING, true,
    );
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.halted).toBe(false);
    expect(haltWrites).toEqual([false]);
  });

  it("writes nothing when the halt state has not changed", async () => {
    // A tick fires several times a second. Rewriting the same boolean on each
    // one is an update storm against the row every other query reads.
    const quiet = fakeRepos([pos({ id: "1" })]);
    await runTick(update(100n * PRICE), quiet.repos, NOW);
    expect(quiet.haltWrites).toEqual([]);

    const stillWide = fakeRepos([pos({ id: "1" })], 1_000_000n * USD, LAST_FUNDING, true);
    await runTick(update(100n * PRICE, 5n * PRICE), stillWide.repos, NOW);
    expect(stillWide.haltWrites).toEqual([]);
  });

  it("publishes net exposure for the execution layer to hedge", async () => {
    const { repos, applied } = fakeRepos([
      pos({ id: "1", notional: 1_000_000n * USD }),
      pos({ id: "2", side: "short", notional: 700_000n * USD }),
    ]);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.netExposure).toBe(300_000n * USD);
    expect(applied).toHaveLength(1);
  });

  it("accrues whole elapsed hours and advances the funding marker by exactly that much", async () => {
    // Marker at 10:30, now 12:00 — one whole hour, not one and a half.
    // A BALANCED book, so the skew component is zero and this asserts the
    // borrow charge alone rather than a sum of two rates.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2", side: "short" })]);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.fundingByPosition.get("1")).toBe(950_000n); // 1bp of 9,500 for 1h
    expect(r.effects?.fundingThrough).toEqual(new Date("2026-09-18T11:30:00Z"));
  });

  it("carries the marker it read, so the write can be guarded against a second process", async () => {
    // fundingThrough alone tells apply_perp_tick where to move the marker but
    // not what it was allowed to move it FROM. Without the read value there is
    // nothing to condition the update on, and two processes that both read
    // 10:30 both advance it to 11:30 and both charge the hour.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2", side: "short" })]);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.fundingFrom).toEqual(LAST_FUNDING);
    expect(r.effects?.fundingThrough).toEqual(new Date("2026-09-18T11:30:00Z"));
  });

  it("accrues nothing on a tick inside the same hour, and leaves the marker alone", async () => {
    // This is the one that matters: ticks fire several times a SECOND, and
    // re-charging the hour on each would be confiscatory within minutes.
    const lastFunding = new Date("2026-09-18T11:30:00Z");
    const { repos } = fakeRepos(
      [pos({ id: "1" }), pos({ id: "2", side: "short" })],
      1_000_000n * USD,
      lastFunding,
    );
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.fundingByPosition.get("1") ?? 0n).toBe(0n);
    expect(r.effects?.fundingThrough).toEqual(lastFunding);
  });

  it("closes a position that has fallen through maintenance margin", async () => {
    const { repos } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(95n * PRICE), repos, NOW);
    const close = r.effects?.closes.find((c) => c.positionId === "1");
    expect(close?.reason).toBe("liquidation");
    expect(close?.penalty).toBeGreaterThan(0n);
  });

  it("splits the liquidation penalty, sending half to the insurance fund", async () => {
    const { repos } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(95n * PRICE), repos, NOW);
    expect(r.effects!.insuranceDelta).toBeGreaterThan(0n);
    expect(r.effects!.revenueBySource.penaltyShare).toBeGreaterThan(0n);
  });

  it("books revenue against its source rather than as one opaque total", async () => {
    // Borrow accrues on a quiet tick; the penalty share only appears when
    // something is actually liquidated. Conflating them would make the fund's
    // net-of-costs split uncomputable.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2", side: "short" })]);
    const quiet = await runTick(update(100n * PRICE), repos, NOW);
    expect(quiet.effects!.revenueBySource.borrow).toBeGreaterThan(0n);
    expect(quiet.effects!.revenueBySource.penaltyShare).toBe(0n);
    expect(quiet.effects!.revenueBySource.performanceFee).toBe(0n);
  });

  it("leaves a healthy book untouched but still publishes exposure", async () => {
    const { repos } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.closes).toHaveLength(0);
    expect(r.effects?.netExposure).toBe(10_000n * USD);
  });

  it("starts the drift timer when the book goes net short past the allowance", async () => {
    // Insurance of 0 means the allowance is 0, so any net short is excess.
    const { repos } = fakeRepos([pos({ id: "1", side: "short" })], 0n);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.driftSince).toEqual(NOW);
  });

  it("keeps a partially-liquidated position's survivor notional in published net exposure", async () => {
    // Mark found empirically (see the paired liquidation test below): with the
    // default long/short pair and one whole hour of funding accrued, 97 lands
    // equity strictly between maintenance margin and the warning multiple, so
    // evaluateLadder returns "partial" rather than "full" for position "1".
    // A prior bug filtered any position appearing in `closes` out of the final
    // book — including a partial's SURVIVING remainder, not just full closes —
    // so netExposure silently dropped the deleveraged position's residual
    // notional. This asserts the survivor's reduced notional is still counted.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2", side: "short" })]);
    const r = await runTick(update(97n * PRICE), repos, NOW);

    const close = r.effects?.closes.find((c) => c.positionId === "1");
    expect(close?.reason).toBe("liquidation");
    expect(close?.fractionBps).toBeLessThan(10_000n); // a genuine partial, not a full close

    // Long survivor notional (10,000 - 5,224bps of 10,000 = 4,776 USD) marked
    // at 97, minus the short's full 10,000 USD marked at 97.
    expect(r.effects?.netExposure).toBe(-5_067_280_000n);
  });

  it("settles the survivor's collateral, landing its equity on the ladder's target", async () => {
    // The fraction the ladder picks solves E − f·P = T·M·(1 − f), which only
    // holds if the closed portion's realised PnL and the penalty are actually
    // DEBITED from the survivor. Shrinking notional alone leaves the trader
    // holding collateral they no longer have: at this fixture the realised loss
    // is 156.72 USD and the penalty 25.34 USD, so a survivor that keeps its
    // 500 USD collateral is 182.06 USD richer than the maths says it is, and
    // the penalty booked to revenue and the insurance fund came from nobody.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2", side: "short" })]);
    const r = await runTick(update(97n * PRICE), repos, NOW);

    const close = r.effects!.closes.find((c) => c.positionId === "1")!;
    expect(close.fractionBps).toBe(5_224n);

    const survivor = r.remaining!.find((p) => p.id === "1")!;
    // 500 collateral + (−156.72 realised, no fee on a loss) − 25.3364 penalty.
    expect(survivor.collateral).toBe(317_943_600n);

    // And that lands exactly where the ladder solved for: post-close equity at
    // the target multiple of post-close maintenance margin, short only by the
    // truncation of f to whole bps.
    const eAfter = equity(survivor, 97n * PRICE);
    const target =
      maintenanceMargin(survivor, 97n * PRICE, DEFAULT_MARKET_PARAMS.mmBps) *
      DEFAULT_MARKET_PARAMS.partialCloseTargetMultiple;
    expect(eAfter).toBe(173_713_600n);
    expect(target).toBe(173_727_000n);
    expect(eAfter).toBeLessThanOrEqual(target);

    // Nothing was conjured: the position no longer needs liquidating.
    expect(evaluateLadder(survivor, 97n * PRICE, DEFAULT_MARKET_PARAMS).kind).toBe("none");
  });

  it("credits a winning partial NET of the performance fee, not gross", async () => {
    // The warning band is not only reached by losing. A position can be
    // marginally PROFITABLE and still fall into it when funding, rather than
    // price, has eaten its collateral — here 400 USD of accrued funding against
    // a +100 USD unrealised gain. Settling the survivor with gross realised PnL
    // would hand the trader back the performance fee that the same close books
    // as revenue: the fee would be collected and refunded in one step.
    const { repos } = fakeRepos([
      pos({ id: "1", fundingOwed: 400n * USD }),
      pos({ id: "2", side: "short" }),
    ]);
    const r = await runTick(update(101n * PRICE), repos, NOW);

    const close = r.effects!.closes.find((c) => c.positionId === "1")!;
    expect(close.fractionBps).toBeLessThan(10_000n);
    expect(close.realisedPnl).toBeGreaterThan(0n);
    expect(close.performanceFee).toBeGreaterThan(0n); // the fee path is live here

    const survivor = r.remaining!.find((p) => p.id === "1")!;
    expect(survivor.collateral).toBe(
      500n * USD + close.realisedPnl - close.performanceFee - close.penalty,
    );
    // Explicitly NOT the gross-PnL settlement, which is richer by the fee.
    expect(survivor.collateral).not.toBe(500n * USD + close.realisedPnl - close.penalty);
  });
});

describe("runTick shortfall waterfall", () => {
  // A close below the bankruptcy price leaves a hole: the loser's loss exceeds
  // the collateral they posted, and under internalisation the winner on the
  // other side is paid out of something. The first leg of the waterfall is the
  // insurance fund, and it is the leg that needs nothing external.
  //
  // Fixture: a 20x long at entry 100 marked at 94, one hour of funding. The
  // book is 100% long, so the skew has no light side and lands on the insurance
  // fund; equity goes to −147.95 USD, all of it shortfall.
  const gappedLong = () => pos({ id: "1" });

  it("draws the shortfall from the insurance fund, debiting it", async () => {
    const { repos } = fakeRepos([gappedLong()], 100n * USD);
    const r = await runTick(update(94n * PRICE), repos, NOW);

    const close = r.effects!.closes.find((c) => c.positionId === "1")!;
    expect(close.fractionBps).toBe(10_000n);
    expect(close.shortfallUncovered).toBe(47_950_000n); // 147.95 short, 100 covered

    // 47.00 unmatched skew + 23.50 penalty share − 100.00 drawn on the fund.
    // NEGATIVE: before this, nothing in the engine could debit the fund at all,
    // so every hole was booked as income and the fund only ever grew.
    expect(r.effects!.insuranceDelta).toBe(-29_500_000n);
  });

  it("records nothing when the close lands above the bankruptcy price", async () => {
    const { repos } = fakeRepos([gappedLong()], 100n * USD);
    const r = await runTick(update(96n * PRICE), repos, NOW);

    const close = r.effects!.closes.find((c) => c.positionId === "1")!;
    expect(close.fractionBps).toBe(10_000n); // a full liquidation, but a clean one
    expect(close.shortfallUncovered).toBe(0n);
    expect(r.effects!.insuranceDelta).toBeGreaterThan(0n);
  });

  it("drains the balance across several closes rather than letting each see the original", async () => {
    // The balance is loaded once per tick. Two gapped positions each 147.95
    // short against a 100 USD fund: the first takes all of it, the second must
    // find it empty. Letting both read the stale figure would draw 200 from a
    // fund holding 100 and report 47.95 uncovered when 147.95 actually is.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2" })], 100n * USD);
    const r = await runTick(update(94n * PRICE), repos, NOW);

    const first = r.effects!.closes.find((c) => c.positionId === "1")!;
    const second = r.effects!.closes.find((c) => c.positionId === "2")!;
    expect(first.shortfallUncovered).toBe(47_950_000n);
    expect(second.shortfallUncovered).toBe(147_950_000n);

    // 94.00 unmatched skew + 2 x 23.50 penalty share − 100.00, drawn once.
    expect(r.effects!.insuranceDelta).toBe(41_000_000n);
  });
});
