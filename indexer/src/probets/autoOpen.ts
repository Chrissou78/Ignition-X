// Open a match-winner market for every eligible game that has none.
//
// Eligibility is lib/probets/lifecycle.ts (every NFL game, ranked college
// games). The unique index probets_markets_one_moneyline_per_event makes this
// safe to run every tick and alongside an operator opening one by hand: the
// second insert is refused, and that refusal is not an error here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { bettingClosesAt, isAutoOpenEligible } from "./shared.js";

const UNIQUE_VIOLATION = "23505";

export async function autoOpenMarkets(db: SupabaseClient, now: number): Promise<{ opened: number; problems: string[] }> {
  const problems: string[] = [];

  const { data: events, error } = await db
    .from("probets_events")
    .select("id, league, home_team, away_team, home_rank, away_rank, starts_at, state, completed")
    .eq("completed", false)
    .eq("state", "pre")
    .gt("starts_at", new Date(now).toISOString());
  if (error) return { opened: 0, problems: [`Auto-open: ${error.message}`] };

  const { data: existing, error: existingError } = await db
    .from("probets_markets")
    .select("event_row_id")
    .eq("kind", "moneyline")
    .not("event_row_id", "is", null);
  if (existingError) return { opened: 0, problems: [`Auto-open: ${existingError.message}`] };
  const taken = new Set((existing ?? []).map((m: any) => Number(m.event_row_id)));

  let opened = 0;
  for (const e of events ?? []) {
    if (taken.has(Number(e.id))) continue;
    if (!isAutoOpenEligible(
      { league: e.league, homeRank: e.home_rank, awayRank: e.away_rank, startsAt: e.starts_at, state: e.state, completed: e.completed },
      now
    )) continue;

    const { data: market, error: marketError } = await db
      .from("probets_markets")
      .insert({
        event_row_id: e.id,
        kind: "moneyline",
        // Same wording as a market opened from the console.
        question: `${e.away_team} at ${e.home_team} — who wins?`,
        subject: null,
        closes_at: bettingClosesAt(e.starts_at).toISOString(),
        created_by: "auto",
      })
      .select("id")
      .single();
    if (marketError) {
      if (marketError.code !== UNIQUE_VIOLATION) problems.push(`Auto-open event ${e.id}: ${marketError.message}`);
      continue;
    }

    const { error: outcomeError } = await db.from("probets_outcomes").insert([
      { market_id: market.id, label: e.away_team, resolver: { side: "away" }, sort_order: 0 },
      { market_id: market.id, label: e.home_team, resolver: { side: "home" }, sort_order: 1 },
    ]);
    if (outcomeError) {
      // A market with no outcomes cannot be bet on or settled. It has no bets
      // yet, so removing it is safe; the next tick tries again.
      await db.from("probets_markets").delete().eq("id", market.id);
      problems.push(`Auto-open event ${e.id} outcomes: ${outcomeError.message}`);
      continue;
    }
    opened += 1;
  }
  return { opened, problems };
}
