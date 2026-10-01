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

/**
 * Holding the platform's boost tokens makes a bet count for more when the
 * winnings are divided: a 1 ETH bet takes the same share of the pot as a
 * 1.5 ETH bet without the boost.
 *
 * WHERE THE EXTRA COMES FROM, because this must not be misread as free money:
 * it comes out of the OTHER winners' share, not from the platform. The pot is
 * still divided in full — boosted bets simply take a bigger slice of it.
 */
export const BOOST_MULTIPLIER = 1.5;

/**
 * The tokens that earn it, from NEXT_PUBLIC_PROBETS_BOOST_TOKENS
 * (comma-separated; on mainnet STAG and BRACKETS). The older single-token
 * NEXT_PUBLIC_PROBETS_BOOST_TOKEN is still read. Unset means no boost anywhere
 * — the perk is off rather than silently applying to some default token.
 *
 * NEXT_PUBLIC_ because the bet slip mentions the perk before a bet is placed;
 * token addresses are not secrets. Eligibility itself is decided server-side.
 * Both names are written out in full so Next.js inlines them at build time.
 */
export function boostTokenAddresses(): string[] {
  const raw = [process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKENS, process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN]
    .filter(Boolean)
    .join(",");
  const valid = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((a) => /^0x[0-9a-f]{40}$/.test(a));
  return [...new Set(valid)];
}

export function isBoostToken(tokenAddress: string): boolean {
  return boostTokenAddresses().includes(tokenAddress.toLowerCase());
}

/**
 * The weight a bet is placed at, from the wallet's combined holdings of the
 * boost tokens (STAG and BRACKETS add together), both sides valued in dollars
 * at bet time on the server.
 *
 * The boost covers the part of the stake the holdings are worth: holdings
 * worth the whole stake or more give the full BOOST_MULTIPLIER; holdings worth
 * half the stake boost half of it, so the bet counts 1 + 0.5 × 0.5 = 1.25×.
 * Nothing held, nothing priced, or no stake gives 1 — an ordinary bet.
 *
 * Rounded to 4 decimals: it is stored on the bet and must read back exactly
 * the value the settlement maths uses.
 */
export function boostMultiplierFor(holdingsUsd: number, stakeUsd: number): number {
  if (!Number.isFinite(holdingsUsd) || !Number.isFinite(stakeUsd) || stakeUsd <= 0 || holdingsUsd <= 0) return 1;
  const covered = Math.min(1, holdingsUsd / stakeUsd);
  return Math.round((1 + (BOOST_MULTIPLIER - 1) * covered) * 10000) / 10000;
}

export interface SkewCheck {
  /** True when the market must be voided rather than settled. */
  skewed: boolean;
  /** Largest single-outcome share of the pool, 0..1. Null with an empty pool. */
  topShare: number | null;
  topLabel: string | null;
  poolEth: number;
}

/**
 * How lopsided a market is, and whether that breaks the rule above.
 *
 * An empty pool is never "skewed": there is nothing to refund and no one to
 * treat unfairly, so such a market is left to settle normally.
 */
export function checkSkew(pools: { label: string; stakeEth: number }[]): SkewCheck {
  const poolEth = pools.reduce((sum, p) => sum + Math.max(0, p.stakeEth), 0);
  if (poolEth <= 0) return { skewed: false, topShare: null, topLabel: null, poolEth: 0 };

  const top = pools.reduce((a, b) => (b.stakeEth > a.stakeEth ? b : a));
  const topShare = top.stakeEth / poolEth;
  return { skewed: topShare > MAX_OUTCOME_SHARE, topShare, topLabel: top.label, poolEth };
}

/** When betting closes for a fixture kicking off at `startsAt`. */
export function bettingClosesAt(startsAt: string | Date): Date {
  const kickoff = new Date(startsAt);
  return new Date(kickoff.getTime() - BETTING_CLOSES_BEFORE_KICKOFF_MS);
}
