// One price update, one pass over one market's book.
//
// Order matters and is not arbitrary:
//   1. Halt on a bad print before anything else reads it.
//   2. Accrue funding, so liquidation decisions see what the trader actually owes.
//   3. Evaluate the ladder against the funded equity.
//   4. Assess drift last, on the book as it stands after closes.
//   5. Publish net exposure for the execution layer.
//
// Everything here is orchestration. Every number comes from core/.
import { BPS, minBig } from "../core/money.js";
import { buildBook, netExposure } from "../core/book.js";
import { assessDrift, netShortAllowance, selectForceCloses } from "../core/drift.js";
import { closePosition } from "../core/fees.js";
import { accrueFunding } from "../core/funding.js";
import { evaluateLadder, splitPenalty } from "../core/liquidation.js";
import { shortfallAmount } from "../core/shortfall.js";
import type { Position } from "../core/types.js";
import type { ClosedPosition, PerpRepositories, TickEffects } from "../db/repositories.js";
import { shouldHalt, type PriceUpdate } from "../price/pyth.js";

export interface TickResult {
  halted: boolean;
  effects: TickEffects | null;
  /**
   * The book as it stands after this tick: survivors of the ladder, with a
   * partial's reduced notional and SETTLED collateral already applied. Null on
   * a halt, when nothing was read.
   *
   * Exposed because a partially-liquidated position's settled collateral is
   * otherwise unobservable from outside — the close row carries the PnL and the
   * penalty, but only the survivor carries the result of applying them, and
   * that result is the one number the ladder's own derivation depends on.
   */
  remaining: Position[] | null;
}

const HOUR_MS = 3_600_000;

export async function runTick(
  u: PriceUpdate,
  repos: PerpRepositories,
  now: Date,
): Promise<TickResult> {
  const market = await repos.loadMarket(u.marketId);
  if (!market) throw new Error(`runTick: unknown market ${u.marketId}`);

  const halt = shouldHalt(u, market.params.confidenceBreakerBps);
  if (halt !== market.halted) {
    // The halt is PERSISTED, not just returned. Pausing liquidations is a
    // decision this function makes and forgets; refusing new positions happens
    // somewhere else entirely, and validateOpen's `halted` argument has no
    // other supplier. It is written as its own small update rather than routed
    // through apply_perp_tick, because the halt path reads nothing and writes
    // nothing else — sending an empty tick payload to flip one boolean would
    // give that transaction a second, unrelated meaning.
    //
    // Only on a CHANGE. Ticks fire several times a second against a row every
    // other query reads.
    await repos.setHalted(u.marketId, halt);
  }

  if (halt) {
    // Beyond the flag, nothing is read and nothing is written. Liquidating on a
    // print Pyth itself is unsure about is how a wide spread becomes a wrongful
    // liquidation.
    return { halted: true, effects: null, remaining: null };
  }

  const positions = await repos.loadOpenPositions(u.marketId);
  const insurance = await repos.insuranceBalance();
  const driftSincePrev = await repos.loadDriftSince(u.marketId);

  const book = buildBook(u.marketId, positions, u.price);
  const allowance = netShortAllowance(insurance, market.params.netShortAllowanceBps);
  const priorDrift = assessDrift(book, allowance, driftSincePrev, now, market.params.driftGraceMs);
  const escalated = priorDrift.kind !== "within";

  // 2. Funding. Whole elapsed hours only — a partial hour accrues next tick.
  const hours = elapsedFundingHours(market.lastFundingAt, now);
  const funding = accrueFunding(positions, book, u.price, market.params, hours, escalated);
  const fundingThrough = hours > 0n
    ? new Date(market.lastFundingAt.getTime() + Number(hours) * HOUR_MS)
    : market.lastFundingAt;

  let insuranceDelta = funding.toInsuranceFund;
  // The fund balance is read ONCE per tick, but several closes can draw on it.
  // Each must see what the ones before it left, or a tick with two gapped
  // positions withdraws the balance twice and reports the second hole as
  // covered. Seeded from the loaded balance and NOT credited with this tick's
  // own inflows: money arriving in the same tick is the conservative thing to
  // leave out.
  let insuranceRemaining = insurance > 0n ? insurance : 0n;
  const revenueBySource = {
    borrow: funding.totalBorrowRevenue,
    performanceFee: 0n,
    penaltyShare: 0n,
  };

  // Apply the accrual in memory so the ladder sees funded equity.
  const funded = positions.map((p) => ({
    ...p,
    fundingOwed: p.fundingOwed + (funding.perPosition.get(p.id) ?? 0n),
  }));

  // 3. Ladder.
  const closes: ClosedPosition[] = [];
  const survivors: Position[] = [];

  for (const p of funded) {
    const action = evaluateLadder(p, u.price, market.params);
    if (action.kind === "none") {
      survivors.push(p);
      continue;
    }

    const fraction = action.kind === "full" ? BPS : action.closeFractionBps;
    const reason = "liquidation" as const;
    const outcome = closePosition(p, u.price, fraction, reason, market.params);
    const split = splitPenalty(action.penalty);

    insuranceDelta += split.toInsuranceFund;
    revenueBySource.penaltyShare += split.toRevenue;
    revenueBySource.performanceFee += outcome.performanceFee;

    // The waterfall's first leg, on a full close only.
    //
    // `evaluateLadder` returns "full" for any equity at or below maintenance —
    // INCLUDING equity below zero, which is a position closing past its own
    // bankruptcy price. Under internalisation the counterparty's profit has no
    // source in that case, and booking the penalty as income while saying
    // nothing about the hole is how a fund that only ever grows hides an
    // insolvency. The fund absorbs what it can; the rest is recorded on the
    // close for the ADL leg, which a later spec executes.
    let shortfallUncovered = 0n;
    if (action.kind === "full") {
      const shortfall = shortfallAmount(p, u.price);
      if (shortfall > 0n) {
        const covered = minBig(shortfall, insuranceRemaining);
        insuranceRemaining -= covered;
        insuranceDelta -= covered;
        shortfallUncovered = shortfall - covered;
      }
    }

    closes.push({
      positionId: p.id, reason, fractionBps: fraction, closePrice: u.price,
      realisedPnl: outcome.realisedPnl, performanceFee: outcome.performanceFee,
      penalty: action.penalty, shortfallUncovered,
    });

    if (action.kind === "partial") {
      // SETTLE the survivor, do not merely shrink it.
      //
      // The fraction the ladder chose solves E − f·P = T·M·(1 − f), and that
      // identity only holds if post-close collateral is C + f·PnL − penalty.
      // Leaving collateral untouched erases the trader's realised loss and
      // funds the penalty — already credited to revenue and the insurance fund
      // above — out of nothing.
      //
      // `netToTrader`, not `realisedPnl`: a position can sit in the warning
      // band while marginally PROFITABLE, when funding rather than price has
      // eaten its collateral. Crediting the gross PnL there would hand the
      // trader back the performance fee that was simultaneously booked as
      // revenue. (On such a close total equity falls by penalty AND fee, so the
      // survivor lands a little under the target rather than on it — the
      // conservative side, and the next tick closes the remainder.)
      survivors.push({
        ...p,
        notional: p.notional - (p.notional * fraction) / BPS,
        collateral: p.collateral + outcome.netToTrader - action.penalty,
      });
    }
  }

  // 4. Drift, reassessed on the book as it stands AFTER closes — liquidating
  // longs is precisely what strands shorts, so measuring before would miss it.
  const bookAfter = buildBook(u.marketId, survivors, u.price);
  const drift = assessDrift(bookAfter, allowance, driftSincePrev, now, market.params.driftGraceMs);

  if (drift.kind === "reducing") {
    const shorts = survivors.filter((p) => p.side === "short");
    for (const p of selectForceCloses(shorts, drift.excess, u.price)) {
      // Force-closed at fair mark with NO liquidation penalty: this trader did
      // nothing wrong, they were stranded by someone else leaving.
      const outcome = closePosition(p, u.price, BPS, "force_close", market.params);
      revenueBySource.performanceFee += outcome.performanceFee;
      closes.push({
        positionId: p.id, reason: "force_close", fractionBps: BPS, closePrice: u.price,
        realisedPnl: outcome.realisedPnl, performanceFee: outcome.performanceFee,
        penalty: 0n, shortfallUncovered: 0n,
      });
    }
  }

  // Only FULLY closed positions leave the book.
  //
  // A partial liquidation records a close for the portion it shed while the
  // position itself survives with a reduced notional. Filtering on "appears in
  // closes" would therefore drop it entirely, and the net exposure published
  // below would omit every position deleveraged this tick — leaving the
  // execution layer to under-hedge by exactly that amount, silently, at the
  // precise moment the book is under stress.
  const fullyClosed = new Set(
    closes.filter((c) => c.fractionBps >= BPS).map((c) => c.positionId),
  );
  const remaining = survivors.filter((p) => !fullyClosed.has(p.id));
  const finalBook = buildBook(u.marketId, remaining, u.price);

  const effects: TickEffects = {
    marketId: u.marketId,
    fundingByPosition: funding.perPosition,
    insuranceDelta,
    revenueBySource,
    closes,
    netExposure: netExposure(finalBook),
    driftSince: drift.kind === "within" ? null : drift.since,
    // The marker as it was READ, so the write can refuse to land if another
    // process has moved it in the meantime.
    fundingFrom: market.lastFundingAt,
    fundingThrough,
    at: now,
  };

  await repos.applyTick(effects);
  return { halted: false, effects, remaining };
}

/**
 * Whole hours elapsed since funding was last accrued through.
 *
 * Funding is an hourly charge and a tick fires on every price push — several
 * times a second. This MUST key off the market's own funding marker, not off
 * anything derived from the positions themselves: deriving it from, say, the
 * oldest position's openedAt would return a whole hour on every tick once any
 * position aged past an hour, re-charging the same hour thousands of times.
 *
 * Whole hours only. A partial hour is not accrued and is picked up by a later
 * tick, and the marker advances by exactly the hours charged so nothing is
 * skipped or double-counted.
 */
export function elapsedFundingHours(lastFundingAt: Date, now: Date): bigint {
  const elapsed = now.getTime() - lastFundingAt.getTime();
  if (elapsed < HOUR_MS) return 0n;
  return BigInt(Math.floor(elapsed / HOUR_MS));
}
