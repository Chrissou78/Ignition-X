// Pass 2: close what has passed its close time, and void what nobody took
// both sides of. place_probets_bet already refuses late bets on its own; this
// keeps the status honest on screen and applies the skew rule at the one
// moment it is meant to apply — on the final pool.
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkSkew, MAX_OUTCOME_SHARE, settleProbetsMarket, type WorkerReport } from "./shared.js";

export async function closeAndVoid(
  db: SupabaseClient,
  now: number
): Promise<{ closed: number; voided: WorkerReport["voided"]; problems: string[] }> {
  const problems: string[] = [];
  const voided: WorkerReport["voided"] = [];

  const { data, error } = await db
    .from("probets_markets")
    .update({ status: "closed" })
    .eq("status", "open")
    .lte("closes_at", new Date(now).toISOString())
    .select("id");
  if (error) return { closed: 0, voided, problems: [`Close: ${error.message}`] };

  for (const m of data ?? []) {
    const { data: pools, error: poolError } = await db
      .from("probets_market_pools")
      .select("label, stake_usd")
      .eq("market_id", m.id);
    if (poolError) {
      problems.push(`Market ${m.id}: ${poolError.message}`);
      continue;
    }
    const skew = checkSkew((pools ?? []).map((p: any) => ({ label: p.label, stakeUsd: Number(p.stake_usd) })));
    if (!skew.skewed) continue;

    const source =
      `auto-void: ${skew.topLabel} held ${(skew.topShare! * 100).toFixed(1)}% of a ` +
      `$${skew.poolUsd.toFixed(2)} pool at close, over the ${MAX_OUTCOME_SHARE * 100}% limit`;
    const result = await settleProbetsMarket(db, m.id, null, source);
    if (!result.ok) {
      problems.push(`Market ${m.id} void failed: ${result.error}`);
      continue;
    }
    voided.push({ marketId: m.id, topShare: skew.topShare!, poolUsd: skew.poolUsd });
  }
  return { closed: data?.length ?? 0, voided, problems };
}
