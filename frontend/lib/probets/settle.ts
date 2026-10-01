// Turning a result into money. SERVER ONLY.
//
// The arithmetic lives in odds.ts and is tested; this file is the plumbing
// around it — read the bets, run settleMarket, hand the payouts to
// apply_probets_settlement, which applies them in one transaction or none.
//
// Settling is the one operation here that is genuinely irreversible: once a
// winner's balance is credited they can request it out. So the source of the
// result is recorded alongside it (settlement_source), and the function
// refuses a market that is already settled rather than paying twice.
import type { SupabaseClient } from "@supabase/supabase-js";
// Relative, not "@/lib/...": the PROBETS worker in indexer/ imports this file
// directly, and the @/ alias only exists inside the Next.js app.
import { settleMarket, roundSettlementToCents } from "./odds";

export interface SettleResult {
  ok: boolean;
  error?: string;
  paid?: number;
  totalPoolUsd?: number;
  totalFeeUsd?: number;
  refunded?: boolean;
}

/**
 * Settle a market on a winning outcome.
 *
 * Pass winningOutcomeId = null to VOID: every stake comes back, no fee. Use
 * that when the market itself was wrong — a fixture cancelled, a question
 * that turned out to be ambiguous — never as a way to unwind a result
 * somebody dislikes.
 */
export async function settleProbetsMarket(
  db: SupabaseClient,
  marketId: number,
  winningOutcomeId: number | null,
  source: string,
  attempt = 0
): Promise<SettleResult> {
  const { data: bets, error } = await db
    .from("probets_bets")
    .select("id, outcome_id, stake_usd, status, weight_multiplier")
    .eq("market_id", marketId)
    .eq("status", "open");

  if (error) return { ok: false, error: error.message };

  const open = (bets ?? []).map((b: any) => ({
    betId: b.id,
    outcomeId: b.outcome_id,
    stakeUsd: Number(b.stake_usd),
    // Read from the row, never recomputed: whether a wallet still holds the
    // boost token now has nothing to do with what it was promised when it
    // staked. See migrations/2026-08-15-probets-boost.sql.
    weightMultiplier: Number(b.weight_multiplier ?? 1),
  }));

  let payouts: { bet_id: number; payout_usd: number; fee_usd: number }[];
  let refunded: boolean;
  let totalPoolUsd: number;
  let totalFeeUsd: number;

  if (winningOutcomeId === null) {
    // Void: hand every stake back untouched. Deliberately not routed through
    // settleMarket — there is no pool to divide, just money to return.
    payouts = open.map((b) => ({ bet_id: b.betId, payout_usd: round2(b.stakeUsd), fee_usd: 0 }));
    refunded = true;
    totalPoolUsd = open.reduce((s, b) => s + b.stakeUsd, 0);
    totalFeeUsd = 0;
  } else {
    const settlement = settleMarket(open, winningOutcomeId);
    payouts = roundSettlementToCents(settlement).map((p) => ({
      bet_id: p.betId,
      payout_usd: p.payoutUsd,
      fee_usd: p.feeUsd,
    }));
    refunded = settlement.refunded;
    totalPoolUsd = settlement.totalPoolUsd;
    totalFeeUsd = payouts.reduce((s, p) => s + p.fee_usd, 0);
  }

  const { data, error: applyError } = await db.rpc("apply_probets_settlement", {
    p_market_id: marketId,
    p_winning_outcome_id: winningOutcomeId,
    p_source: source,
    p_payouts: payouts,
    p_refunded: refunded,
    // The bets were read a moment ago, outside the transaction that applies
    // this. If one landed in between — possible while a market is still open
    // — it would be missing from the payouts and wrongly marked lost. The
    // function refuses on a count mismatch; re-reading and retrying is the
    // whole fix, because the second read includes the late bet.
    p_expected_open_bets: open.length,
  });

  if (applyError) {
    if (applyError.message.includes("bets changed while settling") && attempt < 3) {
      return settleProbetsMarket(db, marketId, winningOutcomeId, source, attempt + 1);
    }
    return { ok: false, error: applyError.message.replace(/^.*probets: /, "") };
  }

  return { ok: true, paid: Number(data ?? 0), totalPoolUsd, totalFeeUsd, refunded };
}

/** Cents — the unit the ledger is read and reconciled in. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
