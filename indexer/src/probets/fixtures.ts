// Pass 1: pull the ESPN scoreboard when there is any point, and store it.
//
// The cheap/expensive decision is lib/probets/schedule.ts (poll hard around
// kickoffs, a few times a day otherwise). A failed pull never counts as
// "recently synced" — that would send the job quiet for six hours precisely
// because it was broken — and is recorded as feed_failing_since instead.
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideSync, describeNextDue, fetchAllFixtures } from "./shared.js";

export interface FixtureReport {
  scoreboardPulled: boolean;
  reason: string;
  nextDue: string;
  fixturesUpserted: number;
  leaguesFailed: string[];
  problems: string[];
}

export async function syncFixtures(db: SupabaseClient, now: number): Promise<FixtureReport> {
  const report: FixtureReport = {
    scoreboardPulled: false, reason: "", nextDue: "", fixturesUpserted: 0, leaguesFailed: [], problems: [],
  };

  const [stateRead, eventsRead, marketsRead] = await Promise.all([
    db.from("probets_sync_state").select("last_fixture_sync_at, feed_failing_since").eq("id", 1).maybeSingle(),
    db.from("probets_events").select("starts_at").eq("completed", false),
    db.from("probets_markets").select("closes_at").eq("status", "open"),
  ]);

  // Deciding on a failed read would be deciding on nothing: an unread sync
  // state looks like "never synced" and pulls ESPN every tick. Skip the tick.
  const readError = stateRead.error ?? eventsRead.error ?? marketsRead.error;
  if (readError) {
    report.reason = "database read failed";
    report.problems.push(`Fixtures: ${readError.message}`);
    return report;
  }
  const syncState = stateRead.data;
  const liveEvents = eventsRead.data;
  const openMarkets = marketsRead.data;

  const decision = decideSync({
    now,
    upcomingKickoffs: (liveEvents ?? []).map((e: any) => Date.parse(e.starts_at)),
    openMarketCloses: (openMarkets ?? []).map((m: any) => Date.parse(m.closes_at)),
    lastFixtureSyncAt: syncState?.last_fixture_sync_at ? Date.parse(syncState.last_fixture_sync_at) : null,
  });
  report.reason = decision.reason;
  report.nextDue = describeNextDue(decision.nextDueAt, now);
  if (!decision.fetchScoreboard) return report;

  report.scoreboardPulled = true;
  const stamp = new Date(now).toISOString();
  const markFailing = async () => {
    const { error } = await db.from("probets_sync_state").upsert(
      { id: 1, feed_failing_since: syncState?.feed_failing_since ?? stamp },
      { onConflict: "id" }
    );
    if (error) report.problems.push(`Sync state: ${error.message}`);
  };

  try {
    const { events, failed } = await fetchAllFixtures();
    report.leaguesFailed = failed;

    const base = (e: (typeof events)[number]) => ({
      league: e.league, event_id: e.eventId, name: e.name, short_name: e.shortName, starts_at: e.startsAt,
      season_year: e.seasonYear, season_type: e.seasonType, week: e.week,
      home_team: e.homeTeam, home_abbr: e.homeAbbr, home_logo: e.homeLogo,
      away_team: e.awayTeam, away_abbr: e.awayAbbr, away_logo: e.awayLogo,
      home_score: e.homeScore, away_score: e.awayScore, state: e.state, completed: e.completed,
      home_rank: e.homeRank, away_rank: e.awayRank, synced_at: stamp,
    });

    // Two batches with the same columns each: a game whose line disappears
    // (ESPN drops it once play starts) keeps the last line it had, instead of
    // being overwritten with nulls.
    const withLine = events.filter((e) => e.line).map((e) => ({
      ...base(e),
      line_provider: e.line!.provider, home_moneyline: e.line!.homeMoneyline, away_moneyline: e.line!.awayMoneyline,
      spread: e.line!.spread, over_under: e.line!.overUnder, line_read_at: stamp,
    }));
    const withoutLine = events.filter((e) => !e.line).map(base);

    let stored = true;
    for (const rows of [withLine, withoutLine]) {
      if (!rows.length) continue;
      const { error } = await db.from("probets_events").upsert(rows, { onConflict: "league,event_id" });
      if (error) {
        stored = false;
        report.problems.push(`Fixture upsert: ${error.message}`);
      } else report.fixturesUpserted += rows.length;
    }

    // Success is stamped only when the fixtures were actually stored. A pull
    // that fetched but failed to save must not send the job quiet for six
    // hours with nothing in the table.
    if (failed.length >= 2 || !stored) await markFailing();
    else {
      const { error } = await db.from("probets_sync_state").upsert(
        { id: 1, last_fixture_sync_at: stamp, feed_failing_since: null },
        { onConflict: "id" }
      );
      if (error) report.problems.push(`Sync state: ${error.message}`);
    }
  } catch (err: any) {
    report.problems.push(`Scoreboard: ${err?.message ?? "unavailable"}`);
    await markFailing();
  }
  return report;
}
