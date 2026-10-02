"use client";

// PROBETS — sports betting and prediction markets.
//
// Deliberately NOT in the platform's steel-and-blue palette: this is a separate product
// with its own identity (navy / orange / gold, shield-and-chevron), so the
// colours come from lib/probets/theme.ts rather than the shared tokens.
//
// Odds are parimutuel — see lib/probets/odds.ts. That has a consequence the
// page has to keep saying out loud: the price on screen is a snapshot of the
// pool, not a price you are locked into. Anyone arriving from a mainstream
// sportsbook will assume fixed odds unless told otherwise, and a bettor who
// finds that out at settlement has been misled by omission.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { notFound, useParams } from "next/navigation";
import { useAccount } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { AdminGate } from "@/components/AdminGate";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { MarketCard } from "@/components/probets/MarketCard";
import { AccountPanel } from "@/components/probets/AccountPanel";
import { useSubdomain } from "@/lib/subdomain-context";
import { probetsAdminHref } from "@/lib/routes";
import { EspnEvent, LeagueKey } from "@/lib/probets/espn";
import { AccountView, MarketView } from "@/lib/probets/types";
import { BETTING_CLOSES_BEFORE_KICKOFF_MS, MAX_OUTCOME_SHARE } from "@/lib/probets/rules";
import { PB, panelStyle, fmtKickoff } from "@/lib/probets/theme";

type Tab = "all" | LeagueKey | "predictions" | "settled";

export default function ProbetsPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const { address } = useAccount();
  const subdomain = useSubdomain();
  const [tab, setTab] = useState<Tab>("all");

  const markets = useQuery<{ markets: MarketView[] }>({
    queryKey: ["probetsMarkets"],
    queryFn: async () => {
      const res = await fetch("/api/probets/markets?status=all");
      if (!res.ok) throw new Error("Markets unavailable");
      return res.json();
    },
    refetchInterval: 30_000,
  });

  const fixtures = useQuery<{ events: EspnEvent[]; failed: LeagueKey[] }>({
    queryKey: ["probetsFixtures"],
    queryFn: async () => {
      const res = await fetch("/api/probets/fixtures");
      if (!res.ok) throw new Error("Fixtures unavailable");
      return res.json();
    },
    refetchInterval: 60_000,
  });

  const account = useQuery<AccountView>({
    queryKey: ["probetsAccount", address],
    queryFn: async () => {
      const res = await fetch(`/api/probets/account?wallet=${address}`);
      if (!res.ok) throw new Error("Account unavailable");
      return res.json();
    },
    enabled: !!address,
    refetchInterval: 30_000,
  });

  const all = markets.data?.markets ?? [];

  const shown = useMemo(() => {
    const live = all.filter((m) => m.status === "open" || m.status === "closed");
    switch (tab) {
      case "all":
        return live;
      case "predictions":
        return live.filter((m) => !m.event);
      case "settled":
        return all.filter((m) => m.status === "settled" || m.status === "voided");
      default:
        return live.filter((m) => m.event?.league === tab);
    }
  }, [all, tab]);

  // Fixtures nobody has opened a market on yet. Listed rather than hidden:
  // "the game exists, there's just nothing to bet on" is useful information,
  // and it is where an operator looks to decide what to put up next.
  const unlisted = useMemo(() => {
    if (tab === "settled" || tab === "predictions") return [];
    const withMarket = new Set(all.filter((m) => m.event).map((m) => `${m.event!.league}-${m.event!.eventId}`));
    return (fixtures.data?.events ?? [])
      .filter((e) => !e.completed && !withMarket.has(`${e.league}-${e.eventId}`))
      .filter((e) => tab === "all" || e.league === tab)
      .slice(0, 25);
  }, [all, fixtures.data, tab]);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        <div
          className="rounded-panel border px-5 py-6 text-center"
          style={{
            borderColor: `${PB.gold}55`,
            background: `radial-gradient(700px 220px at 50% -20%, ${PB.orange}22, transparent 60%), linear-gradient(180deg, ${PB.navy}, ${PB.navyDeep})`,
          }}
        >
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] mb-2" style={{ color: PB.gold }}>
            The home of crypto football betting
          </div>
          <h1 className="font-display font-black uppercase text-4xl md:text-5xl leading-[0.95] text-white">
            PRO<span className="text-chrome">BETS</span>
          </h1>
          <p className="text-sm mt-3 max-w-xl mx-auto" style={{ color: PB.ink }}>
            NFL and NCAA, settled from the scoreboard. Your balance is ETH: deposit ETH, USDG or any token launched on
            HoodXchange and it becomes ETH you bet with and are paid in.
          </p>
        </div>

        {/* Admin-gated while this is in development, same as the NFT and RWA
            products were before launch. See components/AdminGate.tsx. */}
        <AdminGate message="PROBETS is admin-only while it's in development — sign to confirm access.">
          {address && (
            <AccountPanel
              chain={chainConfig}
              account={account.data ?? null}
              onChanged={() => {
                account.refetch();
                markets.refetch();
              }}
            />
          )}

          <div className="flex gap-2 flex-wrap">
            {([
              { key: "all" as const, label: "All" },
              { key: "nfl" as const, label: "NFL" },
              { key: "ncaaf" as const, label: "NCAA" },
              { key: "predictions" as const, label: "Predictions" },
              { key: "settled" as const, label: "Results" },
            ]).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className="px-3.5 py-1.5 rounded-full text-sm font-bold border transition-colors"
                style={
                  tab === t.key
                    ? { background: PB.orange, borderColor: PB.orange, color: PB.navyDeep }
                    : { borderColor: `${PB.gold}44`, color: PB.ink }
                }
              >
                {t.label}
              </button>
            ))}
            <a
              href={probetsAdminHref(chainConfig.slug, subdomain)}
              className="ml-auto px-3.5 py-1.5 rounded-full text-sm font-bold border"
              style={{ borderColor: `${PB.gold}44`, color: PB.gold }}
            >
              Ops
            </a>
          </div>

          {fixtures.data?.failed && fixtures.data.failed.length > 0 && (
            <p className="text-xs text-amber-400">
              {fixtures.data.failed.map((l) => (l === "nfl" ? "NFL" : "NCAA")).join(" and ")} fixtures couldn&rsquo;t
              be loaded just now — the other league is unaffected.
            </p>
          )}

          {markets.isLoading ? (
            <SkeletonRows rows={4} />
          ) : shown.length === 0 ? (
            <p className="text-sm" style={{ color: PB.ink }}>
              {tab === "settled" ? "Nothing settled yet." : "No markets open right now."}
            </p>
          ) : (
            <div className="space-y-2">
              {shown.map((m) => (
                <MarketCard
                  key={m.id}
                  chain={chainConfig}
                  market={m}
                  balanceEth={account.data?.balanceEth ?? 0}
                  connected={!!address}
                  onPlaced={() => {
                    account.refetch();
                    markets.refetch();
                  }}
                />
              ))}
            </div>
          )}

          {unlisted.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
                Fixtures with no market yet
              </h2>
              {unlisted.map((e) => (
                <div
                  key={`${e.league}-${e.eventId}`}
                  className="rounded-panel border px-4 py-2.5 flex items-center justify-between gap-4"
                  style={panelStyle}
                >
                  <div className="min-w-0">
                    <div className="text-sm text-white truncate">
                      {e.awayTeam} <span style={{ color: PB.ink }}>at</span> {e.homeTeam}
                    </div>
                    <div className="text-[11px]" style={{ color: PB.ink }}>
                      {e.league === "nfl" ? "NFL" : "NCAA"} · {fmtKickoff(e.startsAt)}
                    </div>
                  </div>
                  {/* Inventing a price with no pool behind it is the one thing
                      a parimutuel book must never do. */}
                  <span className="text-[11px] shrink-0" style={{ color: PB.ink }}>
                    No market yet
                  </span>
                </div>
              ))}
            </div>
          )}

          <p className="text-[11px] border-t pt-3 leading-relaxed" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
            Odds are set by the bets themselves, not by a bookmaker — your share of the pot depends on what everyone
            else backs, so the price shown <strong>can and does move until betting closes</strong>. It is not the
            price you are locked into. The platform takes 10% of winnings only, never of your stake, and never takes
            a position on the result. If nobody backs the winning outcome, every stake is returned in full with no
            fee taken.
          </p>
          <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
            <strong className="text-cream">Two house rules worth knowing before you stake.</strong> Betting stops{" "}
            {BETTING_CLOSES_BEFORE_KICKOFF_MS / 60000} minutes before kickoff, not at it — late team news shouldn&rsquo;t
            be worth money. And if one outcome ends up holding more than {MAX_OUTCOME_SHARE * 100}% of the pot when
            betting closes, the market is <strong className="text-cream">voided and every stake refunded in full</strong>,
            no fee. A pool that one-sided has no real counterparty: the heavy side would be risking a fortune for
            pennies and the light side would be owed money that isn&rsquo;t there.
          </p>
        </AdminGate>
      </main>
    </PageChrome>
  );
}
