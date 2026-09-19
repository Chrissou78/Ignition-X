// Persistence edge. Everything here is impure; nothing in core/ imports it.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market, DepthSample } from "../core/market.js";
import type { MarketParams } from "../core/config.js";
import type { Position, Side } from "../core/types.js";
import type { CloseReason } from "../core/fees.js";

/**
 * Amounts cross the wire as STRINGS.
 *
 * Postgres numeric(78,0) holds values far beyond Number.MAX_SAFE_INTEGER, and
 * supabase-js will hand back a JS number for a numeric column if you let it —
 * silently rounding a collateral balance. Strings in both directions, bigint
 * everywhere inside.
 */
export function toDbAmount(v: bigint): string {
  return v.toString();
}

export function fromDbAmount(v: string | number): bigint {
  const s = typeof v === "number" ? v.toString() : v;
  const trimmed = s.trim();
  const match = /^(-?\d+)(?:\.0+)?$/.exec(trimmed);
  if (!match) throw new Error(`fromDbAmount: "${s}" is not an integer amount`);
  return BigInt(match[1]!);
}

export interface ClosedPosition {
  positionId: string;
  reason: CloseReason;
  fractionBps: bigint;
  closePrice: bigint;
  realisedPnl: bigint;
  performanceFee: bigint;
  penalty: bigint;
  /**
   * The part of this close's shortfall the insurance fund could not absorb.
   *
   * Recorded rather than dropped because it is the hand-off point to ADL, which
   * is deferred to a later spec. A hole that exists only as a smaller insurance
   * balance is a hole nobody can find afterwards; this is the row that says how
   * much value the book owes and which close created it.
   */
  shortfallUncovered: bigint;
}

/**
 * Platform revenue, broken out by where it came from.
 *
 * Not one aggregate: the fund's 50% is net of direct trading costs, so the
 * split cannot be computed from a single opaque number, and these three lines
 * behave completely differently across a cycle. Borrow interest is steady,
 * performance fees follow trader outcomes, penalty share spikes exactly when
 * the other two are under stress.
 */
export interface RevenueBySource {
  borrow: bigint;
  performanceFee: bigint;
  penaltyShare: bigint;
}

export interface TickEffects {
  marketId: string;
  fundingByPosition: Map<string, bigint>;
  insuranceDelta: bigint;
  revenueBySource: RevenueBySource;
  closes: ClosedPosition[];
  netExposure: bigint;
  driftSince: Date | null;
  /**
   * The funding marker this tick READ, used as an optimistic-concurrency guard
   * on the write.
   *
   * Two engine processes — a pm2 restart with overlap, a blue/green deploy,
   * someone running `npm start` locally against prod — read the same marker,
   * compute the same elapsed hours and both apply them. The in-process Set in
   * main.ts serialises ticks within ONE process and cannot see a second. The
   * update is conditioned on the marker still holding this value, so the loser
   * of the race fails loudly instead of charging the hour twice.
   */
  fundingFrom: Date;
  /** Advances the market's funding marker by exactly the hours charged. */
  fundingThrough: Date;
  at: Date;
}

export interface PerpRepositories {
  loadOpenPositions(marketId: string): Promise<Position[]>;
  loadMarket(marketId: string): Promise<Market | null>;
  loadDepthSamples(marketId: string, since: Date): Promise<DepthSample[]>;
  loadDriftSince(marketId: string): Promise<Date | null>;
  /** Flip the market's halt flag. See Market.halted for why it is persisted. */
  setHalted(marketId: string, halted: boolean): Promise<void>;
  insuranceBalance(): Promise<bigint>;
  applyTick(t: TickEffects): Promise<void>;
}

interface PositionRow {
  id: string; account_id: string; market_id: string; side: Side;
  collateral: string; notional: string; entry_price: string;
  funding_owed: string; opened_at: string;
}

export function supabaseRepositories(client: SupabaseClient): PerpRepositories {
  return {
    async loadOpenPositions(marketId) {
      const { data, error } = await client
        .from("perp_positions")
        .select("id, account_id, market_id, side, collateral, notional, entry_price, funding_owed, opened_at")
        .eq("market_id", marketId)
        .is("closed_at", null);
      if (error) throw new Error(`loadOpenPositions(${marketId}): ${error.message}`);
      return (data ?? []).map((r: PositionRow) => ({
        id: r.id,
        accountId: r.account_id,
        marketId: r.market_id,
        side: r.side,
        collateral: fromDbAmount(r.collateral),
        notional: fromDbAmount(r.notional),
        entryPrice: fromDbAmount(r.entry_price),
        fundingOwed: fromDbAmount(r.funding_owed),
        openedAt: new Date(r.opened_at),
      }));
    },

    async loadMarket(marketId) {
      const { data, error } = await client
        .from("perp_markets")
        .select("id, max_leverage, params, halted, last_funding_at")
        .eq("id", marketId)
        .maybeSingle();
      if (error) throw new Error(`loadMarket(${marketId}): ${error.message}`);
      if (!data) return null;
      return {
        id: data.id as string,
        params: reviveParams(data.params as Record<string, string | number>),
        currentMaxLeverage: data.max_leverage === null ? null : BigInt(data.max_leverage as number),
        halted: data.halted === true,
        lastFundingAt: new Date(data.last_funding_at as string),
      };
    },

    async setHalted(marketId, halted) {
      // Deliberately NOT routed through apply_perp_tick. The halt path reads
      // nothing and writes nothing else — no funding, no closes, no exposure —
      // so pushing it through the tick RPC would mean passing that whole
      // payload as empty just to flip one boolean, and giving the transaction a
      // second meaning. One column, one statement.
      const { error } = await client
        .from("perp_markets")
        .update({ halted, updated_at: new Date().toISOString() })
        .eq("id", marketId);
      if (error) throw new Error(`setHalted(${marketId}, ${halted}): ${error.message}`);
    },

    async loadDepthSamples(marketId, since) {
      const { data, error } = await client
        .from("perp_depth_samples")
        .select("depth_usd, at")
        .eq("market_id", marketId)
        .gte("at", since.toISOString())
        .order("at", { ascending: false });
      if (error) throw new Error(`loadDepthSamples(${marketId}): ${error.message}`);
      return (data ?? []).map((r: { depth_usd: string; at: string }) => ({
        depthUsd: fromDbAmount(r.depth_usd),
        at: new Date(r.at),
      }));
    },

    async loadDriftSince(marketId) {
      const { data, error } = await client
        .from("perp_markets").select("drift_since").eq("id", marketId).maybeSingle();
      if (error) throw new Error(`loadDriftSince(${marketId}): ${error.message}`);
      const raw = data?.drift_since as string | null | undefined;
      return raw ? new Date(raw) : null;
    },

    async insuranceBalance() {
      const { data, error } = await client
        .from("perp_insurance_fund").select("balance").eq("id", 1).single();
      if (error) throw new Error(`insuranceBalance: ${error.message}`);
      return fromDbAmount(data.balance as string);
    },

    async applyTick(t) {
      // One RPC, one transaction. Applying funding, closes and the insurance
      // delta as separate round trips would leave the book inconsistent if the
      // process died between them — and at 20x, "briefly inconsistent" means
      // liquidating against numbers that are already wrong.
      const { error } = await client.rpc("apply_perp_tick", {
        p_market_id: t.marketId,
        p_at: t.at.toISOString(),
        p_funding: Array.from(t.fundingByPosition, ([positionId, amount]) => ({
          position_id: positionId, amount: toDbAmount(amount),
        })),
        p_insurance_delta: toDbAmount(t.insuranceDelta),
        // Zero-amount lines are dropped rather than written: a tick with no
        // liquidations should not leave a row saying it earned nothing.
        p_revenue: (
          [
            ["borrow", t.revenueBySource.borrow],
            ["performance_fee", t.revenueBySource.performanceFee],
            ["penalty_share", t.revenueBySource.penaltyShare],
          ] as const
        )
          .filter(([, amount]) => amount !== 0n)
          .map(([source, amount]) => ({ source, amount: toDbAmount(amount) })),
        p_net_exposure: toDbAmount(t.netExposure),
        p_drift_since: t.driftSince ? t.driftSince.toISOString() : null,
        p_expected_funding_from: t.fundingFrom.toISOString(),
        p_funding_through: t.fundingThrough.toISOString(),
        p_closes: t.closes.map((c) => ({
          position_id: c.positionId, reason: c.reason,
          fraction_bps: toDbAmount(c.fractionBps),
          close_price: toDbAmount(c.closePrice),
          realised_pnl: toDbAmount(c.realisedPnl),
          performance_fee: toDbAmount(c.performanceFee),
          penalty: toDbAmount(c.penalty),
          shortfall_uncovered: toDbAmount(c.shortfallUncovered),
        })),
      });
      if (error) throw new Error(`applyTick(${t.marketId}): ${error.message}`);
    },
  };
}

export function reviveParams(raw: Record<string, string | number>): MarketParams {
  const big = (k: string): bigint => {
    const v = raw[k];
    if (v === undefined) throw new Error(`market params missing "${k}"`);
    return BigInt(v);
  };

  /**
   * The one non-bigint param, and the one that used to bypass `big`'s
   * missing-key throw.
   *
   * `Number(undefined)` is NaN, and NaN poisons the comparison it feeds
   * silently: `now - start > NaN` is false forever, so assessDrift can never
   * reach "reducing" and no short is ever force-closed. The book then sits
   * unhedgeably net short with nothing in any log to say why. A params JSON
   * that is missing this key, or carries a non-numeric value, must fail loudly
   * at load rather than disable a safety mechanism at runtime.
   */
  const num = (k: string): number => {
    const v = raw[k];
    if (v === undefined) throw new Error(`market params missing "${k}"`);
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`market params "${k}" is not a finite number: ${v}`);
    return n;
  };
  return {
    mmBps: big("mmBps"),
    borrowRateBpsPerHour: big("borrowRateBpsPerHour"),
    maxSkewBps: big("maxSkewBps"),
    skewSlope: big("skewSlope"),
    skewEscalationFactor: big("skewEscalationFactor"),
    liquidationPenaltyBps: big("liquidationPenaltyBps"),
    performanceFeeBps: big("performanceFeeBps"),
    partialCloseTargetMultiple: big("partialCloseTargetMultiple"),
    warningMultiple: big("warningMultiple"),
    impactBps: big("impactBps"),
    depthHaircutBps: big("depthHaircutBps"),
    confidenceBreakerBps: big("confidenceBreakerBps"),
    netShortAllowanceBps: big("netShortAllowanceBps"),
    driftGraceMs: num("driftGraceMs"),
  };
}
