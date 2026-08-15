// The house rules of PROBETS, in one file so the page, the API and the
// settlement job cannot disagree about them.

/**
 * Betting stops this far BEFORE kickoff, not at it.
 *
 * Two reasons, and the second is the one that matters. Team news, scratches
 * and late line movement land in the last half hour, so a bet placed at 00:01
 * to kickoff is often a bet placed on information the rest of the pool did
 * not have. And in a parimutuel pool a late arrival dilutes everyone already
 * on that side — the later it can land, the less anyone's quoted price meant.
 */
export const BETTING_CLOSES_BEFORE_KICKOFF_MS = 30 * 60 * 1000;

/**
 * No outcome may hold more than this share of the pool when betting closes.
 *
 * A market at 95/5 is not a market. The 5% side stands to be paid nearly
 * twenty times its stake out of money that mostly is not there, the 95% side
 * is staking a fortune to win pennies, and the platform's 10% of "winnings"
 * on a pot with almost no losing money in it is not worth having either.
 * There has to be a real counterparty for a price to mean anything.
 *
 * So a market that closes above this is VOIDED and every stake comes back in
 * full, with no fee. That is the honest outcome: the platform listed a
 * question nobody wanted both sides of, and keeping people's money for it
 * would be charging them for its own bad call.
 */
export const MAX_OUTCOME_SHARE = 0.8;

/** The counterpart of the rule above, phrased the way it reads on the page. */
export const MIN_COUNTERPART_SHARE = 1 - MAX_OUTCOME_SHARE;

export interface SkewCheck {
  /** True when the market must be voided rather than settled. */
  skewed: boolean;
  /** Largest single-outcome share of the pool, 0..1. Null with an empty pool. */
  topShare: number | null;
  topLabel: string | null;
  poolUsd: number;
}

/**
 * How lopsided a market is, and whether that breaks the rule above.
 *
 * An empty pool is never "skewed": there is nothing to refund and no one to
 * treat unfairly, so such a market is left to settle normally.
 */
export function checkSkew(pools: { label: string; stakeUsd: number }[]): SkewCheck {
  const poolUsd = pools.reduce((sum, p) => sum + Math.max(0, p.stakeUsd), 0);
  if (poolUsd <= 0) return { skewed: false, topShare: null, topLabel: null, poolUsd: 0 };

  const top = pools.reduce((a, b) => (b.stakeUsd > a.stakeUsd ? b : a));
  const topShare = top.stakeUsd / poolUsd;
  return { skewed: topShare > MAX_OUTCOME_SHARE, topShare, topLabel: top.label, poolUsd };
}

/** When betting closes for a fixture kicking off at `startsAt`. */
export function bettingClosesAt(startsAt: string | Date): Date {
  const kickoff = new Date(startsAt);
  return new Date(kickoff.getTime() - BETTING_CLOSES_BEFORE_KICKOFF_MS);
}
