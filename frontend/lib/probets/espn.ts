// lib/probets/espn.ts
//
// Fixtures and results for NFL and NCAA football, from ESPN's public
// scoreboard API.
//
// Verified live on 2026-08-15: the NFL endpoint returned 16 events (2026
// preseason, week 2) and the college endpoint 99 events (2026 regular season,
// week 1), each carrying a stable event id, kickoff time, both teams, live
// scores and a completed flag — everything needed both to open a market and
// to settle it.
//
// It is undocumented and unofficial. ESPN publishes no rate limit and makes no
// guarantee, so responses are cached and every field is treated as optional:
// a shape change must degrade to "no fixtures" rather than throw. Settlement
// reads `completed` and the two scores and nothing else, which is the smallest
// surface this can depend on.

export const LEAGUES = {
  nfl: { path: "football/nfl", label: "NFL" },
  ncaaf: { path: "football/college-football", label: "NCAA" },
} as const;

export type LeagueKey = keyof typeof LEAGUES;

export interface EspnEvent {
  league: LeagueKey;
  eventId: string;
  name: string;
  shortName: string | null;
  startsAt: string;
  seasonYear: number | null;
  seasonType: number | null;
  week: number | null;
  homeTeam: string;
  homeAbbr: string | null;
  homeLogo: string | null;
  awayTeam: string;
  awayAbbr: string | null;
  awayLogo: string | null;
  homeScore: number | null;
  awayScore: number | null;
  /** ESPN's own vocabulary: "pre" | "in" | "post". */
  state: string;
  completed: boolean;
}

const BASE = "https://site.api.espn.com/apis/site/v2/sports";

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Fetch one league's scoreboard. `dates` is YYYYMMDD, or a YYYYMMDD-YYYYMMDD
 *  range; omitted means whatever ESPN considers current. */
export async function fetchScoreboard(league: LeagueKey, dates?: string): Promise<EspnEvent[]> {
  const url = new URL(`${BASE}/${LEAGUES[league].path}/scoreboard`);
  if (dates) url.searchParams.set("dates", dates);
  // College football has ~130 teams; ESPN's default page is smaller than a
  // full Saturday slate, so ask for the lot.
  url.searchParams.set("limit", "400");

  const res = await fetch(url.toString(), {
    headers: { accept: "application/json" },
    next: { revalidate: 60 },
  });
  if (!res.ok) throw new Error(`ESPN ${league} returned ${res.status}`);

  const json = (await res.json()) as any;
  const events: any[] = Array.isArray(json?.events) ? json.events : [];

  return events.flatMap((e): EspnEvent[] => {
    const competition = e?.competitions?.[0];
    const competitors: any[] = Array.isArray(competition?.competitors) ? competition.competitors : [];
    const home = competitors.find((c) => c?.homeAway === "home");
    const away = competitors.find((c) => c?.homeAway === "away");

    // A fixture with no id, no kickoff or only one side named cannot be bet on
    // or settled, so it is dropped rather than stored half-formed.
    if (!e?.id || !e?.date || !home?.team?.displayName || !away?.team?.displayName) return [];

    return [{
      league,
      eventId: String(e.id),
      name: String(e.name ?? `${away.team.displayName} at ${home.team.displayName}`),
      shortName: e.shortName ? String(e.shortName) : null,
      startsAt: new Date(e.date).toISOString(),
      seasonYear: num(json?.season?.year),
      seasonType: num(json?.season?.type),
      week: num(json?.week?.number),
      homeTeam: String(home.team.displayName),
      homeAbbr: home.team.abbreviation ? String(home.team.abbreviation) : null,
      homeLogo: home.team.logo ? String(home.team.logo) : null,
      awayTeam: String(away.team.displayName),
      awayAbbr: away.team.abbreviation ? String(away.team.abbreviation) : null,
      awayLogo: away.team.logo ? String(away.team.logo) : null,
      homeScore: num(home.score),
      awayScore: num(away.score),
      state: String(e?.status?.type?.state ?? competition?.status?.type?.state ?? "pre"),
      completed: Boolean(e?.status?.type?.completed ?? competition?.status?.type?.completed),
    }];
  });
}

/** Both leagues at once. One league failing must not take the other down —
 *  a college outage should never hide the NFL slate. */
export async function fetchAllFixtures(dates?: string): Promise<{ events: EspnEvent[]; failed: LeagueKey[] }> {
  const results = await Promise.allSettled(
    (Object.keys(LEAGUES) as LeagueKey[]).map((l) => fetchScoreboard(l, dates))
  );
  const events: EspnEvent[] = [];
  const failed: LeagueKey[] = [];
  results.forEach((r, i) => {
    const league = (Object.keys(LEAGUES) as LeagueKey[])[i];
    if (r.status === "fulfilled") events.push(...r.value);
    else failed.push(league);
  });
  events.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
  return { events, failed };
}
