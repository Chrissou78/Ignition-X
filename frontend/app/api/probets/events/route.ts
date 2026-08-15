// Fixtures as WE have them stored, with their row ids.
//
// Distinct from /api/probets/fixtures, which is a live passthrough to ESPN.
// A market has to attach to a stored row, so market creation reads this one:
// you cannot open a market on a fixture the sync has never seen.
import { NextRequest, NextResponse } from "next/server";
import { probetsDb } from "@/lib/probets/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const league = req.nextUrl.searchParams.get("league");
  const upcomingOnly = req.nextUrl.searchParams.get("upcoming") !== "false";

  let query = probetsDb
    .from("probets_events")
    .select("id, league, event_id, name, short_name, starts_at, week, home_team, away_team, home_abbr, away_abbr, home_score, away_score, state, completed")
    .order("starts_at", { ascending: true })
    .limit(300);

  if (league) query = query.eq("league", league);
  if (upcomingOnly) query = query.eq("completed", false);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ events: data ?? [] });
}
