// Turning a result into money. SERVER ONLY.
//
// The arithmetic lives in odds.ts and is tested; this file is the plumbing
// around it — read the bets, run settleMarket, hand the payouts to
// apply_probets_settlement, which applies them in one transaction or none.
// Everything is ETH, written to whole gwei.
//
// Settling is the one operation here that is genuinely irreversible: once a
// winner's balance is credited they can request it out. So the source of the
// result is recorded alongside it (settlement_source), and the function
// refuses a market that is already settled rather than paying twice.
import type { SupabaseClient } from "@supabase/supabase-js";
// Relative, not "@/lib/...": the PROBETS worker in indexer/ imports this file
// directly, and the @/ alias only exists inside the Next.js app.
import { settleMarket, roundSettlementToGwei, roundEth } from "./odds";

export interface SettleResult {
  ok: boolean;
  error?: string;
  paid?: number;
  totalPoolEth?: number;
  totalFeeEth?: number;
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
    .select("id, outcome_id, stake_eth, status, weight_multiplier")
    .eq("market_id", marketId)
    .eq("status", "open");

  if (error) return { ok: false, error: error.message };

  const open = (bets ?? []).map((b: any) => ({
    betId: b.id,
    outcomeId: b.outcome_id,
    stakeEth: Number(b.stake_eth),
    // Read from the row, never recomputed: whether a wallet still holds the
    // boost tokens now has nothing to do with what it was promised when it
    // staked.
    weightMultiplier: Number(b.weight_multiplier ?? 1),
  }));

  let payouts: { bet_id: number; payout_eth: number; fee_eth: number }[];
  let refunded: boolean;
  let totalPoolEth: number;
  let totalFeeEth: number;

  if (winningOutcomeId === null) {
    // Void: hand every stake back untouched. Not routed through settleMarket
    // — there is no pool to divide, just money to return.
    payouts = open.map((b) => ({ bet_id: b.betId, payout_eth: roundEth(b.stakeEth), fee_eth: 0 }));
    refunded = true;
    totalPoolEth = roundEth(open.reduce((s, b) => s + b.stakeEth, 0));
    totalFeeEth = 0;
  } else {
    const settlement = settleMarket(open, winningOutcomeId);
    payouts = roundSettlementToGwei(settlement).map((p) => ({
      bet_id: p.betId,
      payout_eth: p.payoutEth,
      fee_eth: p.feeEth,
    }));
    refunded = settlement.refunded;
    totalPoolEth = settlement.totalPoolEth;
    totalFeeEth = payouts.reduce((s, p) => s + p.fee_eth, 0);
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

  return { ok: true, paid: Number(data ?? 0), totalPoolEth, totalFeeEth, refunded };
}
