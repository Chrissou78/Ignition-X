// Every market, with its pool and the odds that fall out of it.
//
// The odds are derived here rather than stored, because a stored odd is a
// stale odd the moment the next bet lands. lib/probets/odds.ts is the single
// implementation, shared with settlement, so what a bettor is quoted and what
// they are eventually paid come from the same function.
import { NextRequest, NextResponse } from "next/server";
import { probetsDb } from "@/lib/probets/db";
import { computeOdds } from "@/lib/probets/odds";
import { MarketView, MarketKind } from "@/lib/probets/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const status = req.nextUrl.searchParams.get("status"); // open | closed | settled | voided | all
  const limit = Math.min(Number(req.nextUrl.searchParams.get("limit") ?? 100), 200);

  let query = probetsDb
    .from("probets_markets")
    .select(
      `id, kind, question, subject, closes_at, status, winning_outcome_id, settled_at, settlement_source,
       probets_events ( league, event_id, name, short_name, starts_at, home_team, away_team,
                        home_abbr, away_abbr, home_score, away_score, state, completed, week,
                        line_provider, home_moneyline, away_moneyline, spread, over_under, line_read_at )`
    )
    .order("closes_at", { ascending: true })
    .limit(limit);

  if (status && status !== "all") query = query.eq("status", status);

  const { data: markets, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!markets?.length) return NextResponse.json({ markets: [] });

  const ids = markets.map((m: any) => m.id);
  const { data: pools, error: poolError } = await probetsDb
    .from("probets_market_pools")
    .select("market_id, outcome_id, label, resolver, sort_order, stake_usd, bet_count")
    .in("market_id", ids);
  if (poolError) return NextResponse.json({ error: poolError.message }, { status: 500 });

  const byMarket = new Map<number, any[]>();
  for (const p of pools ?? []) {
    const list = byMarket.get(p.market_id) ?? [];
    list.push(p);
    byMarket.set(p.market_id, list);
  }

  const views: MarketView[] = markets.map((m: any) => {
    const rows = (byMarket.get(m.id) ?? []).sort((a, b) => a.sort_order - b.sort_order);
    const odds = computeOdds(
      rows.map((r) => ({ outcomeId: r.outcome_id, label: r.label, stakeUsd: Number(r.stake_usd) }))
    );
    const ev = Array.isArray(m.probets_events) ? m.probets_events[0] : m.probets_events;

    return {
      id: m.id,
      kind: m.kind as MarketKind,
      question: m.question,
      subject: m.subject ?? null,
      closesAt: m.closes_at,
      status: m.status,
      winningOutcomeId: m.winning_outcome_id ?? null,
      settledAt: m.settled_at ?? null,
      settlementSource: m.settlement_source ?? null,
      poolUsd: odds.reduce((sum, o) => sum + o.stakeUsd, 0),
      outcomes: odds.map((o, i) => ({
        id: o.outcomeId,
        label: o.label,
        resolver: rows[i]?.resolver ?? null,
        sortOrder: rows[i]?.sort_order ?? i,
        stakeUsd: o.stakeUsd,
        betCount: Number(rows[i]?.bet_count ?? 0),
        impliedProbability: o.impliedProbability,
        decimalOdds: o.decimalOdds,
        americanOdds: o.americanOdds,
        payoutPer100Usd: o.payoutPer100Usd,
      })),
      event: ev
        ? {
            league: ev.league,
            eventId: ev.event_id,
            name: ev.name,
            shortName: ev.short_name,
            startsAt: ev.starts_at,
            homeTeam: ev.home_team,
            awayTeam: ev.away_team,
            homeAbbr: ev.home_abbr,
            awayAbbr: ev.away_abbr,
            homeScore: ev.home_score,
            awayScore: ev.away_score,
            state: ev.state,
            completed: ev.completed,
            week: ev.week,
            line:
              ev.home_moneyline === null && ev.away_moneyline === null
                ? null
                : {
                    provider: ev.line_provider,
                    homeMoneyline: ev.home_moneyline,
                    awayMoneyline: ev.away_moneyline,
                    spread: ev.spread === null ? null : Number(ev.spread),
                    overUnder: ev.over_under === null ? null : Number(ev.over_under),
                    readAt: ev.line_read_at,
                  },
          }
        : null,
    };
  });

  return NextResponse.json({ markets: views });
}
