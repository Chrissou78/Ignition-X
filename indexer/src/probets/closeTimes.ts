// Keep every open game market's close at kickoff minus 30 minutes as ESPN
// moves kickoffs. The rule — earlier always, later only with no bets, refund
// what landed after a close that turned out to have passed — is
// lib/probets/lifecycle.ts. The move itself is correct_probets_close, one
// transaction under the same lock place_probets_bet takes, so a bet can never
// land between the check and the update. refund_probets_bets_after_close then
// retries any refund a failed run left behind.
import type { SupabaseClient } from "@supabase/supabase-js";
import { planCloseTime } from "./shared.js";

export async function syncCloseTimes(
  db: SupabaseClient,
  now: number
): Promise<{ moved: number; refunded: number; problems: string[] }> {
  const problems: string[] = [];
  let moved = 0;
  let refunded = 0;

  const { data: markets, error } = await db
    .from("probets_markets")
    .select("id, closes_at, probets_events ( starts_at )")
    .eq("status", "open")
    .not("event_row_id", "is", null);
  if (error) problems.push(`Close times: ${error.message}`);

  for (const m of (markets ?? []) as any[]) {
    const ev = Array.isArray(m.probets_events) ? m.probets_events[0] : m.probets_events;
    if (!ev?.starts_at) continue;

    // betCount 0 here only decides whether a move is worth attempting; the
    // database re-checks bets under the row lock before moving a close later.
    const plan = planCloseTime({ startsAt: ev.starts_at, currentClosesAt: m.closes_at, betCount: 0, now });
    if (!plan.changed) continue;

    const { data, error: moveError } = await db.rpc("correct_probets_close", {
      p_market_id: m.id,
      p_closes_at: plan.closesAt,
    });
    if (moveError) {
      problems.push(`Market ${m.id} close time: ${moveError.message}`);
      continue;
    }
    if ((data as any)?.moved) moved += 1;
    refunded += Number((data as any)?.refunded ?? 0);
  }

  const { data: swept, error: sweepError } = await db.rpc("refund_probets_bets_after_close");
  if (sweepError) problems.push(`Late-bet refund sweep: ${sweepError.message}`);
  else refunded += Number(swept ?? 0);

  return { moved, refunded, problems };
}
