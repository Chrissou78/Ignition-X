// Keep every open game market's close at kickoff minus 30 minutes as ESPN
// moves kickoffs. The rule — earlier always, later only with no bets, refund
// what landed after a close that turned out to have passed — is
// lib/probets/lifecycle.ts; this file only applies it.
import type { SupabaseClient } from "@supabase/supabase-js";
import { planCloseTime } from "./shared.js";

export async function syncCloseTimes(
  db: SupabaseClient,
  now: number
): Promise<{ moved: number; refunded: number; problems: string[] }> {
  const problems: string[] = [];

  const { data: markets, error } = await db
    .from("probets_markets")
    .select("id, closes_at, probets_events ( starts_at )")
    .eq("status", "open")
    .not("event_row_id", "is", null);
  if (error) return { moved: 0, refunded: 0, problems: [`Close times: ${error.message}`] };
  if (!markets?.length) return { moved: 0, refunded: 0, problems };

  const { data: pools, error: poolError } = await db
    .from("probets_market_pools")
    .select("market_id, bet_count")
    .in("market_id", markets.map((m: any) => m.id));
  if (poolError) return { moved: 0, refunded: 0, problems: [`Close times: ${poolError.message}`] };

  const betCount = new Map<number, number>();
  for (const p of pools ?? []) betCount.set(p.market_id, (betCount.get(p.market_id) ?? 0) + Number(p.bet_count));

  let moved = 0;
  let refunded = 0;
  for (const m of markets as any[]) {
    const ev = Array.isArray(m.probets_events) ? m.probets_events[0] : m.probets_events;
    if (!ev?.starts_at) continue;

    const plan = planCloseTime({ startsAt: ev.starts_at, currentClosesAt: m.closes_at, betCount: betCount.get(m.id) ?? 0, now });
    if (!plan.changed) continue;

    // Close first, refund second: once closes_at is corrected,
    // place_probets_bet refuses anything new, so nothing can slip in between.
    const { error: updateError } = await db.from("probets_markets").update({ closes_at: plan.closesAt }).eq("id", m.id);
    if (updateError) {
      problems.push(`Market ${m.id} close time: ${updateError.message}`);
      continue;
    }
    moved += 1;

    if (plan.refundBetsPlacedAfter) {
      const { data, error: refundError } = await db.rpc("refund_probets_late_bets", {
        p_market_id: m.id,
        p_cutoff: plan.refundBetsPlacedAfter,
      });
      if (refundError) problems.push(`Market ${m.id} late-bet refund: ${refundError.message}`);
      else refunded += Number(data ?? 0);
    }
  }
  return { moved, refunded, problems };
}
