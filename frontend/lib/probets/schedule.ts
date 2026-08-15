// When the sync job actually needs to do the expensive thing.
//
// The job runs on a plain fixed-interval cron, because that is all a cron can
// do. What varies is the WORK: most ticks have nothing to fetch, and calling
// an undocumented public API every minute around the clock to learn that
// nothing has changed is how you get rate-limited on the one afternoon it
// matters.
//
// So the tick is cheap by default and expensive only around events:
//
//   ─────────────●━━━━━━━━━━━━━━━━━━━━━━●─────────────
//        kickoff-45m              kickoff+6h
//        scoreboard polled every tick in here
//
// Outside that window the scoreboard is refreshed a few times a day, enough
// to pick up schedule changes and newly announced fixtures.
//
// NOTE ON WHAT THE CRON IS AND IS NOT FOR. It does not enforce the close.
// place_probets_bet refuses any bet once closes_at has passed, whatever the
// market's status flag says, so a late tick cannot let someone bet on a game
// already under way. The cron's job is prompt SETTLEMENT and an honest status
// on screen — important, but not the security boundary.

/** Scoreboard polling starts this long before kickoff. Comfortably before
 *  betting closes (30 min out), so the last pre-game refresh lands while the
 *  market is still open and the page is still showing live numbers. */
export const PRE_KICKOFF_WINDOW_MS = 45 * 60 * 1000;

/** ...and continues this long after it. American football runs a little over
 *  three hours; six covers overtime, weather delays and a slow final whistle
 *  without polling a finished game all night. */
export const POST_KICKOFF_WINDOW_MS = 6 * 60 * 60 * 1000;

/** With nothing in play, the scoreboard is still refreshed this often — new
 *  fixtures get announced and kickoff times move. */
export const IDLE_REFRESH_MS = 6 * 60 * 60 * 1000;

export interface ScheduleInput {
  now: number;
  /** Kickoff times of every stored fixture that has NOT finished. */
  upcomingKickoffs: number[];
  /** closes_at of every market still open. */
  openMarketCloses: number[];
  /** When the scoreboard was last pulled. Null if never. */
  lastFixtureSyncAt: number | null;
}

export interface ScheduleDecision {
  /** Whether this tick should pull the scoreboard. */
  fetchScoreboard: boolean;
  /** Why, in words, for the ops console and the log. */
  reason: string;
  /** The next moment this job has something real to do, or null if nothing is
   *  scheduled at all. Purely informational — the cron does not read it. */
  nextDueAt: number | null;
}

/**
 * Decide what this tick should do.
 *
 * Deliberately pure and time-injected: "does the job wake up at the right
 * moment" is exactly the kind of thing that is untestable once it reads the
 * clock itself, and exactly the kind of thing that is wrong in a way nobody
 * notices until a game has finished and nobody has been paid.
 */
export function decideSync(input: ScheduleInput): ScheduleDecision {
  const { now, upcomingKickoffs, openMarketCloses, lastFixtureSyncAt } = input;

  // Anything kicking off soon, or plausibly still being played.
  const inPlay = upcomingKickoffs.filter(
    (k) => now >= k - PRE_KICKOFF_WINDOW_MS && now <= k + POST_KICKOFF_WINDOW_MS
  );
  if (inPlay.length > 0) {
    return {
      fetchScoreboard: true,
      reason: `${inPlay.length} fixture${inPlay.length === 1 ? "" : "s"} in play or about to start`,
      nextDueAt: now, // there is work now; the next tick is the next tick
    };
  }

  const staleSince = lastFixtureSyncAt === null ? Infinity : now - lastFixtureSyncAt;
  if (staleSince >= IDLE_REFRESH_MS) {
    return {
      fetchScoreboard: true,
      reason:
        lastFixtureSyncAt === null
          ? "the scoreboard has never been pulled"
          : `fixtures last pulled ${Math.round(staleSince / 3600_000)}h ago`,
      nextDueAt: now,
    };
  }

  // Nothing to fetch. Say when there next will be.
  const candidates: number[] = [];
  for (const k of upcomingKickoffs) {
    const windowOpens = k - PRE_KICKOFF_WINDOW_MS;
    if (windowOpens > now) candidates.push(windowOpens);
  }
  for (const c of openMarketCloses) if (c > now) candidates.push(c);
  if (lastFixtureSyncAt !== null) candidates.push(lastFixtureSyncAt + IDLE_REFRESH_MS);

  return {
    fetchScoreboard: false,
    reason: "nothing in play",
    nextDueAt: candidates.length ? Math.min(...candidates) : null,
  };
}

/** "in 2h 14m", for the ops console. */
export function describeNextDue(nextDueAt: number | null, now: number): string {
  if (nextDueAt === null) return "nothing scheduled";
  const ms = nextDueAt - now;
  if (ms <= 0) return "now";
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `in ${hours}h ${minutes % 60}m`;
  return `in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}
