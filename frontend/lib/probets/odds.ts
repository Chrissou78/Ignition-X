// lib/probets/odds.ts
//
// Parimutuel odds: the odds ARE the pool. Bettors are matched against each
// other rather than against the house, so the platform never takes a position
// and can never lose on a result — it only takes its cut of the winnings.
//
// The consequence bettors must understand, and the UI must therefore state:
// **the price you see is not the price you get.** Odds shown before kickoff
// are a snapshot of the pool as it stands; a large bet arriving after yours on
// the same side dilutes your share. Your actual return is only fixed when
// betting closes. A fixed-odds book works the other way round and people
// arriving from mainstream sportsbooks will assume fixed odds unless told.

/** 10% of the GAIN, never of the stake. A winner who stakes $100 and gets
 *  $150 back is charged on the $50, not the $150 — so a bet that merely
 *  breaks even is never charged at all. */
export const PLATFORM_FEE_BPS = 1000;
const BPS = 10000;

export interface OutcomePool {
  outcomeId: number;
  label: string;
  /** Total staked on this outcome, in USD. */
  stakeUsd: number;
}

export interface OutcomeOdds extends OutcomePool {
  /** Share of the whole pool, 0..1 — the market's implied probability. */
  impliedProbability: number;
  /** Gross multiple on stake before fee. 1 stake returns this much. */
  decimalOdds: number | null;
  /** The same as bettors coming from a sportsbook expect to read it. */
  americanOdds: number | null;
  /** What $100 on this outcome would return in total, net of the fee, at the
   *  pool as it currently stands. Null when nothing is on the other side. */
  payoutPer100Usd: number | null;
}

/**
 * Odds for every outcome from the pool as it stands.
 *
 * A one-sided pool has no odds at all: with nothing staked against you there
 * is nothing to win, and the honest answer is null rather than a made-up
 * number. The UI shows those markets as "no odds yet — be the first on the
 * other side".
 */
export function computeOdds(pools: OutcomePool[]): OutcomeOdds[] {
  const total = pools.reduce((sum, p) => sum + Math.max(0, p.stakeUsd), 0);

  return pools.map((p) => {
    const stake = Math.max(0, p.stakeUsd);
    const opposing = total - stake;

    // Nothing staked anywhere, or nothing on the other side: no return exists.
    const hasOdds = total > 0 && stake > 0 && opposing > 0;

    const grossMultiple = hasOdds ? total / stake : null;
    const netProfitMultiple = hasOdds ? (opposing / stake) * (1 - PLATFORM_FEE_BPS / BPS) : null;

    return {
      ...p,
      impliedProbability: total > 0 ? stake / total : 0,
      decimalOdds: grossMultiple,
      americanOdds: grossMultiple !== null ? toAmerican(grossMultiple) : null,
      payoutPer100Usd: netProfitMultiple !== null ? 100 + 100 * netProfitMultiple : null,
    };
  });
}

/** Decimal to American, the format a US sportsbook bettor reads. */
function toAmerican(decimal: number): number {
  if (decimal >= 2) return Math.round((decimal - 1) * 100);
  return Math.round(-100 / (decimal - 1));
}

export interface Settlement {
  /** Per winning bet: what it gets back in total, and the fee charged. */
  payouts: { betId: number; stakeUsd: number; payoutUsd: number; feeUsd: number }[];
  totalPoolUsd: number;
  totalFeeUsd: number;
  /** True when nobody backed the winner and every stake is returned. */
  refunded: boolean;
}

/**
 * Split the whole pool among the winners, pro-rata by stake, charging the fee
 * only on each winner's profit.
 *
 * When nobody backed the winning outcome there is no one to pay, so every
 * stake is returned in full and no fee is taken — keeping the money rather
 * than refunding it would be the platform profiting from a market it chose to
 * list.
 */
export function settleMarket(
  bets: { betId: number; outcomeId: number; stakeUsd: number; weightMultiplier?: number }[],
  winningOutcomeId: number
): Settlement {
  const totalPoolUsd = bets.reduce((sum, b) => sum + b.stakeUsd, 0);
  const winners = bets.filter((b) => b.outcomeId === winningOutcomeId);

  // The pot is divided by WEIGHT, not by stake. Normally the two are the same
  // — weightMultiplier defaults to 1 — but a boosted bet (see rules.ts) takes
  // a larger slice. The pot itself never grows: a boost moves money between
  // winners, it does not create any, which is why the divisor is the weight
  // total rather than the stake total.
  const weightOf = (b: { stakeUsd: number; weightMultiplier?: number }) =>
    b.stakeUsd * (b.weightMultiplier ?? 1);
  const winnersStake = winners.reduce((sum, b) => sum + b.stakeUsd, 0);
  const winnersWeight = winners.reduce((sum, b) => sum + weightOf(b), 0);

  if (winnersStake <= 0) {
    return {
      payouts: bets.map((b) => ({ betId: b.betId, stakeUsd: b.stakeUsd, payoutUsd: b.stakeUsd, feeUsd: 0 })),
      totalPoolUsd,
      totalFeeUsd: 0,
      refunded: true,
    };
  }

  let totalFeeUsd = 0;
  const payouts = winners.map((b) => {
    const share = weightOf(b) / winnersWeight;
    const gross = totalPoolUsd * share;
    // Profit can be zero when every bet was on the winning side; the fee is
    // then zero too rather than eating into returned stake.
    const profit = Math.max(0, gross - b.stakeUsd);
    const feeUsd = (profit * PLATFORM_FEE_BPS) / BPS;
    totalFeeUsd += feeUsd;
    return { betId: b.betId, stakeUsd: b.stakeUsd, payoutUsd: gross - feeUsd, feeUsd };
  });

  return { payouts, totalPoolUsd, totalFeeUsd, refunded: false };
}

/**
 * The same settlement, in whole cents — the unit the ledger is actually
 * written and read in.
 *
 * Rounding each payout on its own leaves the parts a cent or two off the
 * whole, so the difference is given to the largest winner. Stakes are stored
 * in whole cents, so the pool is exact and the identity that matters —
 * payouts + fees == pool, to the cent — survives the rounding rather than
 * only holding in the floating-point maths above it.
 */
export function roundSettlementToCents(
  settlement: Settlement
): { betId: number; payoutUsd: number; feeUsd: number }[] {
  const cents = settlement.payouts.map((p) => ({
    betId: p.betId,
    payoutUsd: round2(p.payoutUsd),
    feeUsd: round2(p.feeUsd),
  }));

  if (cents.length === 0) return cents;

  const residue = round2(
    settlement.totalPoolUsd - cents.reduce((sum, p) => sum + p.payoutUsd + p.feeUsd, 0)
  );
  if (residue !== 0) {
    const largest = cents.reduce((a, b) => (b.payoutUsd > a.payoutUsd ? b : a));
    largest.payoutUsd = round2(largest.payoutUsd + residue);
  }
  return cents;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
