// Shapes shared by the PROBETS API routes and the pages that read them.
//
// The important idea here is the RESOLVER. A market's outcomes are not just
// labels — each carries a small JSON object saying what fact would make it
// the winner ({"side":"home"}, {"token":"0x…"}). Settlement is then a lookup
// against a source, not a human matching prose to a scoreboard, and a
// settlement can be re-checked later against the same source.
//
// Kinds with no resolver settle by hand. That is stated rather than faked:
// the basic ESPN scoreboard carries the final score and nothing else, so
// "who scores first" and "how many touchdowns" genuinely cannot be read from
// it, and a market that claims to auto-settle but silently never does is
// worse than one that says an operator has to look.

export type MarketKind =
  | "moneyline" // settles from the final score
  | "first_score" // manual: not in the scoreboard payload
  | "total_touchdowns" // manual: not in the scoreboard payload
  | "token_bonds" // settles from launches.graduated
  | "next_bond" // settles from launches.graduated_at
  | "custom"; // manual

export const MARKET_KINDS: { key: MarketKind; label: string; auto: boolean; hint: string }[] = [
  { key: "moneyline", label: "Match winner", auto: true, hint: "Settles itself from the final score." },
  { key: "first_score", label: "First to score", auto: false, hint: "Settled by an operator — not in the scoreboard feed." },
  { key: "total_touchdowns", label: "Total touchdowns", auto: false, hint: "Settled by an operator — not in the scoreboard feed." },
  { key: "token_bonds", label: "Will this token bond?", auto: true, hint: "Settles itself from the token's own graduation." },
  { key: "next_bond", label: "Which token bonds next?", auto: true, hint: "Settles itself when one of the listed tokens graduates." },
  { key: "custom", label: "Custom question", auto: false, hint: "Settled by an operator." },
];

export interface MarketOutcome {
  id: number;
  label: string;
  resolver: Record<string, unknown> | null;
  sortOrder: number;
  stakeEth: number;
  betCount: number;
  impliedProbability: number;
  decimalOdds: number | null;
  americanOdds: number | null;
  payoutPer100: number | null;
}

/** The sportsbook line ESPN publishes for a game. A reference beside the pool
 *  odds; PROBETS never pays from it. */
export interface MarketLine {
  provider: string | null;
  homeMoneyline: number | null;
  awayMoneyline: number | null;
  spread: number | null;
  overUnder: number | null;
  readAt: string | null;
}

export interface MarketView {
  id: number;
  kind: MarketKind;
  question: string;
  subject: Record<string, unknown> | null;
  closesAt: string;
  status: "open" | "closed" | "settled" | "voided";
  winningOutcomeId: number | null;
  settledAt: string | null;
  settlementSource: string | null;
  poolEth: number;
  outcomes: MarketOutcome[];
  event: {
    league: "nfl" | "ncaaf";
    eventId: string;
    name: string;
    shortName: string | null;
    startsAt: string;
    homeTeam: string;
    awayTeam: string;
    homeAbbr: string | null;
    awayAbbr: string | null;
    homeScore: number | null;
    awayScore: number | null;
    state: string;
    completed: boolean;
    week: number | null;
    line: MarketLine | null;
  } | null;
}

export interface BetView {
  id: number;
  marketId: number;
  question: string;
  outcomeLabel: string;
  /** ETH, from the player's balance. */
  stakeEth: number;
  status: "open" | "won" | "lost" | "refunded";
  payoutEth: number | null;
  feeEth: number | null;
  placedAt: string;
  settledAt: string | null;
}

/** A deposit as it arrived. Non-ETH deposits show as pending until they have
 *  been converted, and are then credited exactly the ETH the conversion
 *  returned. */
export interface DepositView {
  id: number;
  tokenSymbol: string | null;
  tokenAmount: number;
  status: "credited" | "pending_conversion" | "converted";
  ethCredited: number | null;
  txHash: string;
  createdAt: string;
}

export interface AccountView {
  wallet: string;
  balanceEth: number;
  bets: BetView[];
  deposits: DepositView[];
  withdrawals: {
    id: number;
    amountEth: number;
    payoutAddress: string;
    status: "pending" | "paid" | "rejected";
    txHash: string | null;
    note: string | null;
    requestedAt: string;
  }[];
}

/** One run of the PROBETS worker (indexer/src/probets/worker.ts), as stored in
 *  probets_sync_state.last_report and shown in the ops console. */
export interface WorkerReport {
  ranAt: string;
  scoreboardPulled: boolean;
  reason: string;
  nextDue: string;
  fixturesUpserted: number;
  leaguesFailed: string[];
  marketsOpened: number;
  closeTimesMoved: number;
  lateBetsRefunded: number;
  marketsClosed: number;
  voided: { marketId: number; topShare: number; poolEth: number }[];
  settled: { marketId: number; outcome: string; source: string }[];
  problems: string[];
}
