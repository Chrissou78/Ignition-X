// When a market opens by itself, and where its close time belongs.
//
// Pure and time-injected, like schedule.ts: the worker in indexer/ and the
// tests both call these, and neither should depend on the clock.
import { BETTING_CLOSES_BEFORE_KICKOFF_MS, bettingClosesAt } from "./rules";

/** College games open automatically only when a ranked team is playing.
 *  There are ~60 a week; most unranked ones would sit empty and be refunded. */
export const AUTO_OPEN_MAX_RANK = 25;

export interface AutoOpenCandidate {
  league: "nfl" | "ncaaf";
  homeRank: number | null;
  awayRank: number | null;
  startsAt: string;
  state: string;
  completed: boolean;
}

export function isAutoOpenEligible(e: AutoOpenCandidate, now: number): boolean {
  if (e.completed || e.state !== "pre") return false;
  // A market that would be closed the moment it opened is not worth opening.
  if (Date.parse(e.startsAt) - BETTING_CLOSES_BEFORE_KICKOFF_MS <= now) return false;
  if (e.league === "nfl") return true;
  const ranked = (r: number | null) => r !== null && r >= 1 && r <= AUTO_OPEN_MAX_RANK;
  return ranked(e.homeRank) || ranked(e.awayRank);
}

export interface ClosePlan {
  closesAt: string;
  changed: boolean;
  /** When set, every open bet placed after this instant must be refunded:
   *  it landed after the real close, once the game turned out to start
   *  earlier than the market thought. */
  refundBetsPlacedAfter: string | null;
}

/**
 * Re-derive a game market's close from its current kickoff.
 *
 * Earlier is always applied — a market must never stay open past its real
 * close. Later is applied only while nobody has bet: a bettor who staked
 * against a pool that was about to close is entitled to that close.
 */
export function planCloseTime(input: {
  startsAt: string;
  currentClosesAt: string;
  betCount: number;
  now: number;
}): ClosePlan {
  const target = bettingClosesAt(input.startsAt).getTime();
  const current = Date.parse(input.currentClosesAt);

  if (target === current) return { closesAt: input.currentClosesAt, changed: false, refundBetsPlacedAfter: null };

  if (target > current) {
    if (input.betCount > 0) return { closesAt: input.currentClosesAt, changed: false, refundBetsPlacedAfter: null };
    return { closesAt: new Date(target).toISOString(), changed: true, refundBetsPlacedAfter: null };
  }

  // Earlier. If the new close is still ahead, every bet so far was placed
  // before it and stands. If it has already passed, bets after it are late.
  const closesAt = new Date(target).toISOString();
  return { closesAt, changed: true, refundBetsPlacedAfter: target <= input.now ? closesAt : null };
}
