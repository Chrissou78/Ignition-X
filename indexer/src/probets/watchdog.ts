// The conditions an operator must hear about, because the worker cannot fix
// them itself: a match nobody could settle, a feed that stopped answering,
// and anything a pass reported as a problem.
import type { SupabaseClient } from "@supabase/supabase-js";
import { alertOnce } from "./alerts.js";

const UNSETTLED_AFTER_KICKOFF_MS = 8 * 60 * 60 * 1000;
const FEED_FAILING_ALERT_MS = 2 * 60 * 60 * 1000;

export async function watchdog(db: SupabaseClient, now: number, problems: string[]): Promise<void> {
  const cutoff = new Date(now - UNSETTLED_AFTER_KICKOFF_MS).toISOString();
  const { data: stuck, error: stuckError } = await db
    .from("probets_markets")
    .select("id, question, probets_events!inner ( starts_at )")
    .eq("kind", "moneyline")
    .in("status", ["open", "closed"])
    .lt("probets_events.starts_at", cutoff);
  if (stuckError) problems.push(`Watchdog (unsettled markets): ${stuckError.message}`);
  for (const m of (stuck ?? []) as any[]) {
    await alertOnce(db, `unsettled:${m.id}`,
      `PROBETS: market ${m.id} ("${m.question}") is still unsettled 8 hours after kickoff. Settle it from the console.`);
  }

  const { data: state, error: stateError } = await db
    .from("probets_sync_state")
    .select("feed_failing_since")
    .eq("id", 1)
    .maybeSingle();
  if (stateError) problems.push(`Watchdog (feed state): ${stateError.message}`);
  if (state?.feed_failing_since && now - Date.parse(state.feed_failing_since) > FEED_FAILING_ALERT_MS) {
    await alertOnce(db, `feed:${state.feed_failing_since}`,
      `PROBETS: the ESPN scoreboard has been failing since ${state.feed_failing_since}. Nothing settles until it is back.`);
  }

  // A problem that repeats every tick alerts once a day, not once a minute.
  const day = new Date(now).toISOString().slice(0, 10);
  for (const p of problems) await alertOnce(db, `problem:${day}:${p}`, `PROBETS: ${p}`);
}
