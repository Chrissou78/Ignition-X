// Pass 3: settle every closed, checked market a re-readable source can answer.
//
// Run every minute for all kinds, and every ten seconds for the bond kinds
// (after bondEarlyClose and closeAndVoid), so a bond market settles seconds
// after its token graduates rather than on the next minute.
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveMarket, settleProbetsMarket, type WorkerReport } from "./shared.js";

export async function settleMarkets(
  db: SupabaseClient,
  now: number,
  kinds?: string[]
): Promise<{ settled: WorkerReport["settled"]; problems: string[] }> {
  const problems: string[] = [];
  const settled: WorkerReport["settled"] = [];

  let query = db
    .from("probets_markets")
    .select(
      `id, kind, question, subject, closes_at, status, created_at,
       probets_events ( league, event_id, home_score, away_score, state, completed ),
       probets_outcomes ( id, label, resolver )`
    )
    // Only a closed market that has passed its 80% check (closeAndVoid) is
    // paid. Nothing settles from "open": a bond market answered early is
    // closed first (bondEarlyClose.ts), so every market takes the same
    // close → check → settle path.
    .eq("status", "closed")
    .not("skew_checked_at", "is", null);
  if (kinds?.length) query = query.in("kind", kinds);

  const { data: pending, error } = await query;
  if (error) return { settled, problems: [`Load markets: ${error.message}`] };

  const findLaunch = async (token: string) => {
    const { data, error } = await db
      .from("launches")
      .select("graduated, graduated_at")
      .ilike("token_address", token)
      .maybeSingle();
    // A failed read must never look like "not graduated": past a deadline that
    // would settle "no" — irreversibly — on nothing. Throwing leaves the
    // market unsettled and records the problem; the next pass tries again.
    if (error) throw new Error(`launch lookup for ${token}: ${error.message}`);
    return (data as { graduated: boolean; graduated_at: string | null } | null) ?? null;
  };

  for (const m of (pending ?? []) as any[]) {
    const event = Array.isArray(m.probets_events) ? m.probets_events[0] : m.probets_events;
    try {
      const resolution = await resolveMarket({
        market: { kind: m.kind, subject: m.subject, closes_at: m.closes_at, created_at: m.created_at },
        outcomes: m.probets_outcomes ?? [],
        event: event ?? null,
        now,
        findLaunch,
      });
      if (!resolution) continue;

      const result = await settleProbetsMarket(db, m.id, resolution.outcomeId, resolution.source);
      if (!result.ok) {
        problems.push(`Market ${m.id}: ${result.error}`);
        continue;
      }
      settled.push({
        marketId: m.id,
        outcome: resolution.outcomeId === null ? "voided" : resolution.label,
        source: resolution.source,
      });
    } catch (err: any) {
      problems.push(`Market ${m.id}: ${err?.message ?? "settlement failed"}`);
    }
  }
  return { settled, problems };
}
