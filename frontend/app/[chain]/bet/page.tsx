"use client";

// PROBETS — sports betting and prediction markets.
//
// Deliberately NOT in the platform's green palette: this is a separate product
// with its own identity (navy / orange / gold, shield-and-chevron), so the
// colours are set locally rather than pulled from the shared theme tokens.
//
// Odds are parimutuel — see lib/probets/odds.ts. That has a consequence the
// page has to keep saying out loud: the price on screen is a snapshot of the
// pool, not the price you are locked into. Anyone arriving from a mainstream
// sportsbook will assume fixed odds unless told otherwise.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { notFound, useParams } from "next/navigation";
import { getChainConfig } from "@/config/chains";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { AdminGate } from "@/components/AdminGate";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { EspnEvent, LeagueKey } from "@/lib/probets/espn";

const NAVY = "#0B1E3D";
const NAVY_DEEP = "#071630";
const ORANGE = "#F26722";
const GOLD = "#E9B949";

type LeagueFilter = "all" | LeagueKey;

export default function ProbetsPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const [league, setLeague] = useState<LeagueFilter>("all");

  const { data, isLoading, isError } = useQuery<{ events: EspnEvent[]; failed: LeagueKey[] }>({
    queryKey: ["probetsFixtures"],
    queryFn: async () => {
      const res = await fetch("/api/probets/fixtures");
      if (!res.ok) throw new Error("Fixtures unavailable");
      return res.json();
    },
    refetchInterval: 60_000,
  });

  const events = useMemo(() => {
    const all = data?.events ?? [];
    return league === "all" ? all : all.filter((e) => e.league === league);
  }, [data, league]);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        <div
          className="rounded-panel border px-5 py-6 text-center"
          style={{
            borderColor: `${GOLD}55`,
            background: `radial-gradient(700px 220px at 50% -20%, ${ORANGE}22, transparent 60%), linear-gradient(180deg, ${NAVY}, ${NAVY_DEEP})`,
          }}
        >
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] mb-2" style={{ color: GOLD }}>
            The home of crypto football betting
          </div>
          <h1 className="font-display font-black uppercase text-4xl md:text-5xl leading-[0.95] text-white">
            PRO<span style={{ color: ORANGE }}>BETS</span>
          </h1>
          <p className="text-sm mt-3 max-w-xl mx-auto" style={{ color: "#9FB3D1" }}>
            NFL and NCAA, settled from the scoreboard. Bet with ETH, USDG or any token launched on HoodXchange —
            everything is priced in dollars the moment you bet.
          </p>
        </div>

        {/* Admin-gated while this is in development, same as the NFT and RWA
            products were before launch. See components/AdminGate.tsx. */}
        <AdminGate message="PROBETS is admin-only while it's in development — sign to confirm access.">
          <div className="flex gap-2">
            {([
              { key: "all" as const, label: "All" },
              { key: "nfl" as const, label: "NFL" },
              { key: "ncaaf" as const, label: "NCAA" },
            ]).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setLeague(t.key)}
                className="px-3.5 py-1.5 rounded-full text-sm font-bold border transition-colors"
                style={
                  league === t.key
                    ? { background: ORANGE, borderColor: ORANGE, color: "#0B1E3D" }
                    : { borderColor: `${GOLD}44`, color: "#9FB3D1" }
                }
              >
                {t.label}
              </button>
            ))}
          </div>

          {data?.failed && data.failed.length > 0 && (
            <p className="text-xs text-amber-400">
              {data.failed.map((l) => (l === "nfl" ? "NFL" : "NCAA")).join(" and ")} fixtures couldn&rsquo;t be loaded
              just now — the other league is unaffected.
            </p>
          )}

          {isLoading ? (
            <SkeletonRows rows={6} />
          ) : isError ? (
            <p className="text-sm text-muted">Fixtures are unavailable right now.</p>
          ) : events.length === 0 ? (
            <p className="text-sm text-muted">No fixtures scheduled.</p>
          ) : (
            <div className="space-y-2">
              {events.map((e) => (
                <FixtureRow key={`${e.league}-${e.eventId}`} event={e} />
              ))}
            </div>
          )}

          <p className="text-[11px] text-muted border-t border-line pt-3">
            Odds are set by the bets themselves, not by a bookmaker — your share of the pot depends on what everyone
            else backs, so the price shown can move until betting closes. The platform takes 10% of winnings only, never
            of your stake, and never takes a position on the result.
          </p>
        </AdminGate>
      </main>
    </PageChrome>
  );
}

function FixtureRow({ event }: { event: EspnEvent }) {
  const kickoff = new Date(event.startsAt);
  const live = event.state === "in";
  const done = event.completed;

  return (
    <div
      className="rounded-panel border px-4 py-3 flex items-center justify-between gap-4"
      style={{ borderColor: `${GOLD}33`, background: `linear-gradient(180deg, ${NAVY}, ${NAVY_DEEP})` }}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <span
            className="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded"
            style={{ background: event.league === "nfl" ? ORANGE : GOLD, color: NAVY_DEEP }}
          >
            {event.league === "nfl" ? "NFL" : "NCAA"}
          </span>
          {live && <span className="text-[10px] font-bold uppercase text-red-400">● Live</span>}
          {done && <span className="text-[10px] font-bold uppercase" style={{ color: "#9FB3D1" }}>Final</span>}
        </div>
        <div className="text-sm font-bold text-white truncate">
          {event.awayTeam} <span style={{ color: "#9FB3D1" }}>at</span> {event.homeTeam}
        </div>
        <div className="text-[11px]" style={{ color: "#9FB3D1" }}>
          {kickoff.toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" })}{" "}
          {kickoff.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
          {event.week ? ` · Week ${event.week}` : ""}
        </div>
      </div>

      <div className="text-right shrink-0">
        {done || live ? (
          <div className="font-mono font-black text-lg text-white">
            {event.awayScore ?? 0} <span style={{ color: "#9FB3D1" }}>–</span> {event.homeScore ?? 0}
          </div>
        ) : (
          // No market exists for this fixture yet, so there is nothing to
          // quote. Inventing a price here would be the one thing a parimutuel
          // book must never do.
          <div className="text-[11px]" style={{ color: "#9FB3D1" }}>
            No market yet
          </div>
        )}
      </div>
    </div>
  );
}
