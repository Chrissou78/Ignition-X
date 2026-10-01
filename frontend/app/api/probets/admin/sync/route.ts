// The job that keeps PROBETS honest without anyone watching it.
//
// Three passes, in order:
//   1. Pull the scoreboard and refresh every fixture we know about.
//   2. Close any market whose kickoff has passed, so no bet lands after the
//      pool it would join has stopped moving.
//   3. Settle everything that can be settled from a source we can re-read.
//
// Only kinds with a checkable resolver are settled here. "Who scores first"
// and "how many touchdowns" are NOT in the scoreboard payload, so they are
// left for an operator rather than guessed at — see lib/probets/types.ts.
//
// Runnable two ways: an admin signature from the console, or a shared secret
// header so it can be put on a schedule. Without a scheduler this still works,
// it just means markets close and settle when someone opens the console.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb } from "@/lib/probets/db";
import { fetchAllFixtures } from "@/lib/probets/espn";
import { settleProbetsMarket } from "@/lib/probets/settle";
import { checkSkew, MAX_OUTCOME_SHARE } from "@/lib/probets/rules";
import { decideSync, describeNextDue } from "@/lib/probets/schedule";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface SyncReport {
  /** What this tick decided to do, and when there is next real work. */
  scoreboardPulled: boolean;
  reason: string;
  nextDue: string;
  fixturesUpserted: number;
  leaguesFailed: string[];
  marketsClosed: number;
  /** Closed too one-sided to be a real market — every stake refunded. */
  voided: { marketId: number; topShare: number; poolUsd: number }[];
  settled: { marketId: number; outcome: string; source: string }[];
  problems: string[];
}

async function authorize(req: NextRequest, body: any): Promise<boolean> {
  const secret = process.env.PROBETS_CRON_SECRET;
  const header = req.headers.get("x-probets-cron-secret");
  if (secret && header && header === secret) return true;
  return verifyAdmin(body?.wallet, body?.signature, body?.timestamp);
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  if (!(await authorize(req, body))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const report: SyncReport = {
    scoreboardPulled: false,
    reason: "",
    nextDue: "",
    fixturesUpserted: 0,
    leaguesFailed: [],
    marketsClosed: 0,
    voided: [],
    settled: [],
    problems: [],
  };

  // --- 1. Fixtures, but only when there is any point ---------------------
  //
  // The cron ticks often so settlement is prompt; the scoreboard is pulled
  // only around kickoffs and a few times a day otherwise. See
  // lib/probets/schedule.ts for the windows and why.
  const now = Date.now();

  const [{ data: syncState }, { data: liveEvents }, { data: openMarkets }] = await Promise.all([
    probetsDb.from("probets_sync_state").select("last_fixture_sync_at").eq("id", 1).maybeSingle(),
    probetsDb.from("probets_events").select("starts_at").eq("completed", false),
    probetsDb.from("probets_markets").select("closes_at").eq("status", "open"),
  ]);

  const decision = decideSync({
    now,
    upcomingKickoffs: (liveEvents ?? []).map((e: any) => new Date(e.starts_at).getTime()),
    openMarketCloses: (openMarkets ?? []).map((m: any) => new Date(m.closes_at).getTime()),
    lastFixtureSyncAt: syncState?.last_fixture_sync_at
      ? new Date(syncState.last_fixture_sync_at).getTime()
      : null,
  });
  report.reason = decision.reason;
  report.nextDue = describeNextDue(decision.nextDueAt, now);

  if (decision.fetchScoreboard) {
    report.scoreboardPulled = true;
    try {
      const { events, failed } = await fetchAllFixtures();
      report.leaguesFailed = failed;
      if (events.length) {
        const rows = events.map((e) => ({
          league: e.league,
          event_id: e.eventId,
          name: e.name,
          short_name: e.shortName,
          starts_at: e.startsAt,
          season_year: e.seasonYear,
          season_type: e.seasonType,
          week: e.week,
          home_team: e.homeTeam,
          home_abbr: e.homeAbbr,
          home_logo: e.homeLogo,
          away_team: e.awayTeam,
          away_abbr: e.awayAbbr,
          away_logo: e.awayLogo,
          home_score: e.homeScore,
          away_score: e.awayScore,
          state: e.state,
          completed: e.completed,
          synced_at: new Date().toISOString(),
        }));
        const { error } = await probetsDb
          .from("probets_events")
          .upsert(rows, { onConflict: "league,event_id" });
        if (error) report.problems.push(`Fixture upsert: ${error.message}`);
        else report.fixturesUpserted = rows.length;
      }
      // Stamped only on a fetch that actually landed. A failed pull must not
      // count as "recently synced" — that would send the job quiet for six
      // hours precisely because it was broken.
      if (failed.length < 2) {
        // upsert, not update: if the singleton row is missing (a migration
        // applied without its seed insert, a truncated table) an update
        // matches nothing and silently succeeds. The timestamp would then
        // never be recorded, the throttle would never engage, and the job
        // would pull the scoreboard on EVERY tick — the exact behaviour this
        // whole file exists to avoid, failing silently.
        await probetsDb
          .from("probets_sync_state")
          .upsert({ id: 1, last_fixture_sync_at: new Date().toISOString() }, { onConflict: "id" });
      }
    } catch (err: any) {
      report.problems.push(`Scoreboard: ${err?.message ?? "unavailable"}`);
    }
  }

  // --- 2. Close what has started, and void what nobody took both sides of -
  {
    const { data, error } = await probetsDb
      .from("probets_markets")
      .update({ status: "closed" })
      .eq("status", "open")
      .lte("closes_at", new Date().toISOString())
      .select("id");

    if (error) {
      report.problems.push(`Close: ${error.message}`);
    } else {
      report.marketsClosed = data?.length ?? 0;

      // The skew rule is applied at the moment betting closes, on the final
      // pool — checking earlier would void markets that were still filling
      // out, and checking later would mean settling one that should not have
      // run. See lib/probets/rules.ts for why a 95/5 pool is not a market.
      for (const m of data ?? []) {
        const { data: pools, error: poolError } = await probetsDb
          .from("probets_market_pools")
          .select("label, stake_usd")
          .eq("market_id", m.id);
        if (poolError) {
          report.problems.push(`Market ${m.id}: ${poolError.message}`);
          continue;
        }

        const skew = checkSkew((pools ?? []).map((p: any) => ({ label: p.label, stakeUsd: Number(p.stake_usd) })));
        if (!skew.skewed) continue;

        const source =
          `auto-void: ${skew.topLabel} held ${(skew.topShare! * 100).toFixed(1)}% of a ` +
          `$${skew.poolUsd.toFixed(2)} pool at close, over the ${MAX_OUTCOME_SHARE * 100}% limit`;
        const result = await settleProbetsMarket(probetsDb, m.id, null, source);
        if (!result.ok) {
          report.problems.push(`Market ${m.id} void failed: ${result.error}`);
          continue;
        }
        report.voided.push({ marketId: m.id, topShare: skew.topShare!, poolUsd: skew.poolUsd });
      }
    }
  }

  // --- 3. Settle what can be settled ------------------------------------
  const { data: pending, error: pendingError } = await probetsDb
    .from("probets_markets")
    .select(
      `id, kind, question, subject, closes_at, status, created_at,
       probets_events ( league, event_id, home_score, away_score, state, completed ),
       probets_outcomes ( id, label, resolver )`
    )
    .in("status", ["open", "closed"]);

  if (pendingError) {
    report.problems.push(`Load markets: ${pendingError.message}`);
    return NextResponse.json(report);
  }

  for (const market of pending ?? []) {
    const m = market as any;
    const outcomes = (m.probets_outcomes ?? []) as { id: number; label: string; resolver: any }[];
    const event = Array.isArray(m.probets_events) ? m.probets_events[0] : m.probets_events;

    try {
      const decision = await decide(m, outcomes, event);
      if (!decision) continue;

      const result = await settleProbetsMarket(probetsDb, m.id, decision.outcomeId, decision.source);
      if (!result.ok) {
        report.problems.push(`Market ${m.id}: ${result.error}`);
        continue;
      }
      report.settled.push({
        marketId: m.id,
        outcome: decision.outcomeId === null ? "voided" : decision.label,
        source: decision.source,
      });
    } catch (err: any) {
      report.problems.push(`Market ${m.id}: ${err?.message ?? "settlement failed"}`);
    }
  }

  await probetsDb.from("probets_sync_state").upsert(
    {
      id: 1,
      last_run_at: new Date().toISOString(),
      last_reason: `${decision.reason}${decision.fetchScoreboard ? " (pulled)" : ""}`,
    },
    { onConflict: "id" }
  );

  return NextResponse.json(report);
}

interface Decision {
  outcomeId: number | null;
  label: string;
  source: string;
}

/** Null means "nothing to do yet" — the overwhelmingly common answer, and the
 *  only safe default. A market is never settled on a guess. */
async function decide(
  market: any,
  outcomes: { id: number; label: string; resolver: any }[],
  event: any
): Promise<Decision | null> {
  switch (market.kind) {
    case "moneyline": {
      if (!event?.completed) return null;
      const home = Number(event.home_score);
      const away = Number(event.away_score);
      if (!Number.isFinite(home) || !Number.isFinite(away)) return null;

      // A tie is a real football result, and no moneyline outcome is true in
      // one. Refunding is the only defensible answer: nobody was wrong.
      if (home === away) {
        return { outcomeId: null, label: "tie", source: `espn:${event.league}/${event.event_id} ${away}-${home} (tie)` };
      }
      const side = home > away ? "home" : "away";
      const winner = outcomes.find((o) => o.resolver?.side === side);
      if (!winner) return null; // market built without resolvers — operator's job
      return {
        outcomeId: winner.id,
        label: winner.label,
        source: `espn:${event.league}/${event.event_id} ${away}-${home}`,
      };
    }

    case "token_bonds": {
      const token = String(market.subject?.token ?? "");
      if (!token) return null;
      const launch = await findLaunch(token);
      const yes = outcomes.find((o) => o.resolver?.bonds === true);
      const no = outcomes.find((o) => o.resolver?.bonds === false);
      if (!yes || !no) return null;

      if (launch?.graduated) {
        return { outcomeId: yes.id, label: yes.label, source: `launches:${token} graduated ${launch.graduated_at}` };
      }
      // Not bonded, and the window is over: "no" is now a fact, not a wait.
      const deadline = new Date(String(market.subject?.resolveBy ?? market.closes_at));
      if (Date.now() > deadline.getTime()) {
        return { outcomeId: no.id, label: no.label, source: `launches:${token} not graduated by ${deadline.toISOString()}` };
      }
      return null;
    }

    case "next_bond": {
      // First of the listed tokens to graduate AFTER the market opened. The
      // "after" matters: a token that had already bonded when the question
      // was asked was never a live answer to it.
      const opened = new Date(market.created_at).getTime();
      let best: { outcome: { id: number; label: string }; at: number; token: string } | null = null;

      for (const o of outcomes) {
        const token = String(o.resolver?.token ?? "");
        if (!token) continue;
        const launch = await findLaunch(token);
        if (!launch?.graduated || !launch.graduated_at) continue;
        const at = new Date(launch.graduated_at).getTime();
        if (!Number.isFinite(at) || at <= opened) continue;
        if (!best || at < best.at) best = { outcome: o, at, token };
      }

      if (best) {
        return {
          outcomeId: best.outcome.id,
          label: best.outcome.label,
          source: `launches:${best.token} graduated ${new Date(best.at).toISOString()}`,
        };
      }
      // Nobody bonded and the window closed — no listed answer was right, so
      // every stake goes back rather than being kept for a non-event.
      if (Date.now() > new Date(String(market.subject?.resolveBy ?? market.closes_at)).getTime()) {
        return { outcomeId: null, label: "no token bonded", source: "launches: none graduated in window" };
      }
      return null;
    }

    default:
      return null; // first_score, total_touchdowns, custom — operator settles
  }
}

async function findLaunch(token: string): Promise<{ graduated: boolean; graduated_at: string | null } | null> {
  const { data } = await probetsDb
    .from("launches")
    .select("graduated, graduated_at")
    .ilike("token_address", token)
    .maybeSingle();
  return (data as any) ?? null;
}
