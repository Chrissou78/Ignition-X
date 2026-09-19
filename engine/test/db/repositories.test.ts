import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { USD, PRICE } from "../../src/core/money.js";
import {
  toDbAmount, fromDbAmount, supabaseRepositories, reviveParams, type TickEffects,
} from "../../src/db/repositories.js";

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

describe("reviveParams", () => {
  const complete: Record<string, string | number> = {
    mmBps: 125, borrowRateBpsPerHour: 1, maxSkewBps: 50, skewSlope: 100,
    skewEscalationFactor: 5, liquidationPenaltyBps: 50, performanceFeeBps: 500,
    partialCloseTargetMultiple: 3, warningMultiple: 2, impactBps: 50,
    depthHaircutBps: 3_000, confidenceBreakerBps: 100, netShortAllowanceBps: 2_000,
    driftGraceMs: 600_000,
  };

  it("revives a complete params blob", () => {
    const p = reviveParams(complete);
    expect(p.mmBps).toBe(125n);
    expect(p.driftGraceMs).toBe(600_000);
  });

  it("throws on a missing driftGraceMs instead of handing back NaN", () => {
    // Number(undefined) is NaN, and NaN disables the drift grace period
    // SILENTLY: `now - start > NaN` is false forever, so assessDrift never
    // reaches "reducing", no short is ever force-closed, and the book sits
    // unhedgeably net short with nothing anywhere saying so. Every other key
    // goes through a helper that throws; this one bypassed it.
    const { driftGraceMs: _omitted, ...without } = complete;
    expect(() => reviveParams(without)).toThrow(/driftGraceMs/);
  });

  it("throws on a non-numeric driftGraceMs", () => {
    expect(() => reviveParams({ ...complete, driftGraceMs: "ten minutes" }))
      .toThrow(/driftGraceMs/);
  });
});

/**
 * The RPC argument object is the whole contract with apply_perp_tick. A value
 * the engine computes but never sends is a value the transaction cannot apply,
 * and nothing else in this codebase inspects that object.
 */
function captureRpc() {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { error: null };
    },
  } as unknown as SupabaseClient;
  return { repos: supabaseRepositories(client), calls };
}

const effects = (over: Partial<TickEffects> = {}): TickEffects => ({
  marketId: "SOL",
  fundingByPosition: new Map(),
  insuranceDelta: 0n,
  revenueBySource: { borrow: 0n, performanceFee: 0n, penaltyShare: 0n },
  closes: [],
  netExposure: 0n,
  driftSince: null,
  fundingFrom: new Date("2026-09-18T10:30:00Z"),
  fundingThrough: new Date("2026-09-18T11:30:00Z"),
  at: new Date("2026-09-18T12:00:00Z"),
  ...over,
});

describe("applyTick payload", () => {
  it("sends the uncovered shortfall, so the hole reaches the close row", async () => {
    const { repos, calls } = captureRpc();
    await repos.applyTick(effects({
      closes: [{
        positionId: "p1", reason: "liquidation", fractionBps: 10_000n,
        closePrice: 94n * PRICE, realisedPnl: -600n * USD, performanceFee: 0n,
        penalty: 47n * USD, shortfallUncovered: 47_950_000n,
      }],
    }));

    const closes = calls[0]!.args["p_closes"] as Array<Record<string, string>>;
    expect(closes[0]!["shortfall_uncovered"]).toBe("47950000");
  });

  it("sends the funding marker the tick READ, not only the one it advances to", async () => {
    // Without the expected-from marker, apply_perp_tick has nothing to guard its
    // last_funding_at update against, and two engine processes reading the same
    // marker both charge the same hour. An in-process Set does not survive a
    // pm2 restart with overlap, a blue/green deploy, or a local `npm start`.
    const { repos, calls } = captureRpc();
    await repos.applyTick(effects());

    expect(calls[0]!.args["p_expected_funding_from"]).toBe("2026-09-18T10:30:00.000Z");
    expect(calls[0]!.args["p_funding_through"]).toBe("2026-09-18T11:30:00.000Z");
  });
});
