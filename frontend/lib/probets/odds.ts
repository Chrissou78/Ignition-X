// lib/probets/odds.ts
//
// Parimutuel odds: the odds ARE the pool. Bettors are matched against each
// other rather than against the house, so the platform never takes a position
// and can never lose on a result — it only takes its cut of the winnings.
//
// Every amount here is ETH, PROBETS' unit of account. The maths itself does
// not care about the unit; the names say ETH so nobody reading a payout has to
// wonder what it is in.
//
// The consequence bettors must understand, and the UI must therefore state:
// **the price you see is not the price you get.** Odds shown before kickoff
// are a snapshot of the pool as it stands; a large bet arriving after yours on
// the same side dilutes your share. Your actual return is only fixed when
// betting closes.

/** 10% of the GAIN, never of the stake. A winner who stakes 1 ETH and gets
 *  1.5 back is charged on the 0.5, not the 1.5 — so a bet that merely breaks
 *  even is never charged at all. */
export const PLATFORM_FEE_BPS = 1000;
const BPS = 10000;

/** ETH is written to the ledger to whole gwei. Nine decimals is far below any
 *  amount anyone bets, and small enough that integer arithmetic on it stays
 *  exact in a JavaScript number. */
export const ETH_DECIMALS = 9;
const UNIT = 10 ** ETH_DECIMALS;

/** Round an ETH amount to whole gwei. */
export function roundEth(eth: number): number {
  return Math.round(eth * UNIT) / UNIT;
}

/** Wei to ETH, truncated to whole gwei — never rounded up, so a deposit is
 *  never credited more than actually arrived. Done in bigint so 0.1 ETH is
 *  exactly 0.1, not 0.09999999 after a float multiply. */
export function weiToEth(wei: bigint): number {
  return Number(wei / 1_000_000_000n) / UNIT;
}

export interface OutcomePool {
  outcomeId: number;
  label: string;
  /** Total staked on this outcome, in ETH. */
  stakeEth: number;
}

export interface OutcomeOdds extends OutcomePool {
  /** Share of the whole pool, 0..1 — the market's implied probability. */
  impliedProbability: number;
  /** Gross multiple on stake before fee. 1 staked returns this much. */
  decimalOdds: number | null;
  /** The same as bettors coming from a sportsbook expect to read it. */
  americanOdds: number | null;
  /** What 100 staked on this outcome would return in total, net of the fee,
   *  at the pool as it currently stands. Unit-free. Null when nothing is on
   *  the other side. */
  payoutPer100: number | null;
}

/**
 * Odds for every outcome from the pool as it stands.
 *
 * A one-sided pool has no odds at all: with nothing staked against you there
 * is nothing to win, and the honest answer is null rather than a made-up
 * number.
 */
export function computeOdds(pools: OutcomePool[]): OutcomeOdds[] {
  const total = pools.reduce((sum, p) => sum + Math.max(0, p.stakeEth), 0);

  return pools.map((p) => {
    const stake = Math.max(0, p.stakeEth);
    const opposing = total - stake;
    const hasOdds = total > 0 && stake > 0 && opposing > 0;

    const grossMultiple = hasOdds ? total / stake : null;
    const netProfitMultiple = hasOdds ? (opposing / stake) * (1 - PLATFORM_FEE_BPS / BPS) : null;

    return {
      ...p,
      impliedProbability: total > 0 ? stake / total : 0,
      decimalOdds: grossMultiple,
      americanOdds: grossMultiple !== null ? toAmerican(grossMultiple) : null,
      payoutPer100: netProfitMultiple !== null ? 100 + 100 * netProfitMultiple : null,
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
  payouts: { betId: number; stakeEth: number; payoutEth: number; feeEth: number }[];
  totalPoolEth: number;
  totalFeeEth: number;
  /** True when nobody backed the winner and every stake is returned. */
  refunded: boolean;
}

/**
 * Split the whole pool among the winners, pro-rata by weight, charging the fee
 * only on each winner's profit.
 *
 * When nobody backed the winning outcome there is no one to pay, so every
 * stake is returned in full and no fee is taken.
 */
export function settleMarket(
  bets: { betId: number; outcomeId: number; stakeEth: number; weightMultiplier?: number }[],
  winningOutcomeId: number
): Settlement {
  const totalPoolEth = bets.reduce((sum, b) => sum + b.stakeEth, 0);
  const winners = bets.filter((b) => b.outcomeId === winningOutcomeId);

  // The pot is divided by WEIGHT, not by stake. A boosted bet (see rules.ts)
  // takes a larger slice; the pot itself never grows, so the extra comes out
  // of the other winners' share, never the platform's.
  const weightOf = (b: { stakeEth: number; weightMultiplier?: number }) => b.stakeEth * (b.weightMultiplier ?? 1);
  const winnersStake = winners.reduce((sum, b) => sum + b.stakeEth, 0);
  const winnersWeight = winners.reduce((sum, b) => sum + weightOf(b), 0);

  if (winnersStake <= 0) {
    return {
      payouts: bets.map((b) => ({ betId: b.betId, stakeEth: b.stakeEth, payoutEth: b.stakeEth, feeEth: 0 })),
      totalPoolEth,
      totalFeeEth: 0,
      refunded: true,
    };
  }

  let totalFeeEth = 0;
  const payouts = winners.map((b) => {
    const share = weightOf(b) / winnersWeight;
    const gross = totalPoolEth * share;
    // Profit can be zero when every bet was on the winning side; the fee is
    // then zero too rather than eating into returned stake.
    const profit = Math.max(0, gross - b.stakeEth);
    const feeEth = (profit * PLATFORM_FEE_BPS) / BPS;
    totalFeeEth += feeEth;
    return { betId: b.betId, stakeEth: b.stakeEth, payoutEth: gross - feeEth, feeEth };
  });

  return { payouts, totalPoolEth, totalFeeEth, refunded: false };
}

/**
 * The same settlement, in whole gwei — the unit the ledger is written in.
 *
 * Done in integer gwei, not in floats: rounding each payout on its own leaves
 * the parts a gwei or two off the whole, so the difference goes to the largest
 * winner, and the identity that matters — payouts + fees == pool, to the gwei —
 * holds exactly rather than only in the floating-point maths above.
 */
export function roundSettlementToGwei(settlement: Settlement): { betId: number; payoutEth: number; feeEth: number }[] {
  const units = settlement.payouts.map((p) => ({
    betId: p.betId,
    payout: Math.round(p.payoutEth * UNIT),
    fee: Math.round(p.feeEth * UNIT),
  }));
  if (units.length === 0) return [];

  const residue = Math.round(settlement.totalPoolEth * UNIT) - units.reduce((sum, p) => sum + p.payout + p.fee, 0);
  if (residue !== 0) {
    const largest = units.reduce((a, b) => (b.payout > a.payout ? b : a));
    largest.payout += residue;
  }
  return units.map((p) => ({ betId: p.betId, payoutEth: p.payout / UNIT, feeEth: p.fee / UNIT }));
}
