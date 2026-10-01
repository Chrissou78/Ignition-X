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

export interface EspnLine {
  provider: string | null;
  /** American odds, e.g. -290 / +235. */
  homeMoneyline: number | null;
  awayMoneyline: number | null;
  spread: number | null;
  overUnder: number | null;
}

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
  /** AP ranking, 1–25. Null when unranked — ESPN reports that as 99. */
  homeRank: number | null;
  awayRank: number | null;
  /** The sportsbook line ESPN carries for the game, for reference only:
   *  PROBETS pays from its own pool and never from this. */
  line: EspnLine | null;
}

const BASE = "https://site.api.espn.com/apis/site/v2/sports";

// Number(null) and Number("") are both 0, which would turn a missing score
// into a real one: a finished game with no score would read as 0-0 and be
// refunded as a tie. Missing is null, never zero.
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** "+235" → 235, "-290" → -290, "EVEN" → 100. Anything else is null: the
 *  line is a reference, so an unreadable one is simply not shown. */
export function parseAmerican(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim().toUpperCase();
  if (s === "EVEN" || s === "EV") return 100;
  if (!/^[+-]?\d+$/.test(s)) return null;
  return Number(s);
}

/** ESPN uses 99 for "unranked"; only a real 1–25 ranking is kept. */
function rank(c: any): number | null {
  const r = num(c?.curatedRank?.current);
  return r !== null && r >= 1 && r <= 25 ? r : null;
}

function readLine(competition: any): EspnLine | null {
  const o = Array.isArray(competition?.odds) ? competition.odds[0] : null;
  if (!o) return null;
  const ml = o?.moneyline;
  const line: EspnLine = {
    provider: o?.provider?.name ? String(o.provider.name) : null,
    homeMoneyline: parseAmerican(ml?.home?.close?.odds ?? ml?.home?.open?.odds ?? o?.homeTeamOdds?.moneyLine),
    awayMoneyline: parseAmerican(ml?.away?.close?.odds ?? ml?.away?.open?.odds ?? o?.awayTeamOdds?.moneyLine),
    spread: num(o?.spread),
    overUnder: num(o?.overUnder),
  };
  const empty =
    line.homeMoneyline === null && line.awayMoneyline === null && line.spread === null && line.overUnder === null;
  return empty ? null : line;
}

/** One league's scoreboard JSON into fixtures. Pure, so it is testable
 *  without the network; every field is optional because the API is
 *  unofficial and a shape change must degrade to "no fixtures". */
export function parseScoreboard(json: unknown, league: LeagueKey): EspnEvent[] {
  const root = json as any;
  const events: any[] = Array.isArray(root?.events) ? root.events : [];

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
      seasonYear: num(root?.season?.year),
      seasonType: num(root?.season?.type),
      week: num(root?.week?.number),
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
      homeRank: rank(home),
      awayRank: rank(away),
      line: readLine(competition),
    }];
  });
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
    // The worker holds one lock for every pass; a hung request must not stall
    // settlement for the default five minutes.
    signal: AbortSignal.timeout(15_000),
    headers: { accept: "application/json" },
    next: { revalidate: 60 },
  });
  if (!res.ok) throw new Error(`ESPN ${league} returned ${res.status}`);

  return parseScoreboard(await res.json(), league);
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
