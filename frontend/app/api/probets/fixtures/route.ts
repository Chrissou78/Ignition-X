// Upcoming NFL and NCAA fixtures for the bet pages.
//
// Proxied through our own route rather than called from the browser so the
// upstream is cached once per minute for everyone, and so a shape change or an
// outage at ESPN degrades to an empty slate with a named failure rather than
// an unhandled error in the client.
import { NextRequest, NextResponse } from "next/server";
import { fetchAllFixtures, LeagueKey } from "@/lib/probets/espn";

export async function GET(req: NextRequest) {
  const dates = req.nextUrl.searchParams.get("dates") ?? undefined;

  try {
    const { events, failed } = await fetchAllFixtures(dates ?? undefined);
    return NextResponse.json(
      { events, failed },
      { headers: { "cache-control": "public, s-maxage=60, stale-while-revalidate=120" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { events: [], failed: ["nfl", "ncaaf"] as LeagueKey[], error: err?.message ?? "Fixtures unavailable" },
      { status: 502 }
    );
  }
}
