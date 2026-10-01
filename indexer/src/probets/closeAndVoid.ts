// Pass 2: close what has passed its close time, and apply the 80% rule to
// every closed market that has not passed it yet. place_probets_bet already
// refuses late bets on its own; this keeps the status honest on screen and
// applies the skew rule on the final pool.
//
// The check is recorded (skew_checked_at) rather than assumed from the
// moment of closing: a check that fails is retried on the next tick, and
// settleMarkets will not pay a closed market until it has passed.
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkSkew, MAX_OUTCOME_SHARE, roundEth, settleProbetsMarket, type WorkerReport } from "./shared.js";

export async function closeAndVoid(
  db: SupabaseClient,
  now: number
): Promise<{ closed: number; voided: WorkerReport["voided"]; problems: string[] }> {
  const problems: string[] = [];
  const voided: WorkerReport["voided"] = [];
  const stamp = new Date(now).toISOString();

  const { data: justClosed, error } = await db
    .from("probets_markets")
    .update({ status: "closed" })
    .eq("status", "open")
    .lte("closes_at", stamp)
    .select("id");
  if (error) problems.push(`Close: ${error.message}`);
  const closed = justClosed?.length ?? 0;

  // The markets closed just now, and any an earlier failed pass left behind.
  const { data: unchecked, error: uncheckedError } = await db
    .from("probets_markets")
    .select("id")
    .eq("status", "closed")
    .is("skew_checked_at", null);
  if (uncheckedError) {
    problems.push(`Skew check: ${uncheckedError.message}`);
    return { closed, voided, problems };
  }

  for (const m of unchecked ?? []) {
    const { data: pools, error: poolError } = await db
      .from("probets_market_pools")
      .select("label, stake_eth")
      .eq("market_id", m.id);
    if (poolError) {
      problems.push(`Market ${m.id}: ${poolError.message}`);
      continue;
    }

    const skew = checkSkew((pools ?? []).map((p: any) => ({ label: p.label, stakeEth: Number(p.stake_eth) })));
    if (!skew.skewed) {
      const { error: markError } = await db
        .from("probets_markets")
        .update({ skew_checked_at: stamp })
        .eq("id", m.id)
        .eq("status", "closed");
      if (markError) problems.push(`Market ${m.id} skew mark: ${markError.message}`);
      continue;
    }

    const source =
      `auto-void: ${skew.topLabel} held ${(skew.topShare! * 100).toFixed(1)}% of a ` +
      `${roundEth(skew.poolEth)} ETH pool at close, over the ${MAX_OUTCOME_SHARE * 100}% limit`;
    const result = await settleProbetsMarket(db, m.id, null, source);
    if (!result.ok) {
      problems.push(`Market ${m.id} void failed: ${result.error}`);
      continue;
    }
    voided.push({ marketId: m.id, topShare: skew.topShare!, poolEth: skew.poolEth });
  }
  return { closed, voided, problems };
}
