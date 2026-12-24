// frontend/app/[chain]/leaderboard/page.tsx
"use client";
import { useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Trophy, Medal, Flame, Droplet, Users, LineChart, AlertTriangle } from "lucide-react";
import { getChainConfig, ChainUiConfig } from "@/config/chains";
import { useLaunchesWithStats, EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { V2Badge } from "@/components/v2/V2Badge";
import { formatUsd } from "@/lib/format";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { supabase } from "@/lib/supabase";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";
import { SkeletonRows } from "@/components/ui/Skeleton";

// Admin-declared rug flags (see indexer/migrations/2026-08-08-rugged-launches.sql
// and app/admin/page.tsx's Projects folder) — a map of launch_id -> reason,
// used to badge both the flagged project's own row AND any builder row for
// a wallet that has at least one flagged launch (derived below, not stored
// as a separate builder-level fact).
function useRuggedLaunchIds(chain: ChainUiConfig | undefined) {
  const query = useQuery<Map<number, string | null>>({
    queryKey: ["ruggedLaunches", chain?.slug],
    enabled: !!chain,
    queryFn: async () => {
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain!.slug).single();
      if (!chainRow) return new Map();
      const { data, error } = await supabase.from("rugged_launches").select("launch_id, reason").eq("chain_id", chainRow.id);
      if (error) throw error;
      return new Map((data ?? []).map((r) => [r.launch_id, r.reason]));
    },
  });
  return query.data ?? new Map<number, string | null>();
}

function shortenAddress(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

const MEDAL_COLORS = ["text-award-gold", "text-award-silver", "text-award-bronze"];
const PROJECTS_PAGE_SIZE = 40;

interface BuilderRow {
  creator: string;
  launchCount: number;
  totalVolumeWeth: number;
  athMcapEth: number;
  holderCount: number;
  totalBurned: number;
  builderScore: number;
  hasRuggedLaunch: boolean;
}

// Same equal-weight normalization idea as each project's own trendingScore
// (see useLaunchesWithStats.ts) — applied here to CUMULATIVE per-builder
// totals instead of a single project's, so a builder with several
// consistently-solid launches can outrank one with a single huge hit if
// their overall footprint (summed volume, ATH, holders, burns) is bigger.
function buildBuilderRows(launches: EnrichedLaunch[], ruggedIds: Map<number, string | null>): BuilderRow[] {
  const byCreator = new Map<string, EnrichedLaunch[]>();
  for (const l of launches) {
    const key = l.creator.toLowerCase();
    const arr = byCreator.get(key) ?? [];
    arr.push(l);
    byCreator.set(key, arr);
  }

  const raw = [...byCreator.entries()].map(([creator, group]) => ({
    creator: group[0].creator,
    launchCount: group.length,
    totalVolumeWeth: group.reduce((s, l) => s + l.totalVolumeWeth, 0),
    athMcapEth: group.reduce((s, l) => s + l.athMcapEth, 0),
    holderCount: group.reduce((s, l) => s + l.holderCount, 0),
    totalBurned: group.reduce((s, l) => s + l.totalBurned, 0),
    hasRuggedLaunch: group.some((l) => ruggedIds.has(l.id)),
  }));

  const maxVolume = Math.max(1, ...raw.map((r) => r.totalVolumeWeth));
  const maxAth = Math.max(1, ...raw.map((r) => r.athMcapEth));
  const maxHolders = Math.max(1, ...raw.map((r) => r.holderCount));
  const maxBurned = Math.max(1, ...raw.map((r) => r.totalBurned));

  return raw
    .map((r) => ({
      ...r,
      builderScore:
        (r.totalVolumeWeth / maxVolume + r.athMcapEth / maxAth + r.holderCount / maxHolders + r.totalBurned / maxBurned) / 4,
    }))
    .sort((a, b) => b.builderScore - a.builderScore);
}

export default function LeaderboardPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const subdomain = useSubdomain();
  const { launches, isLoading, wethUsdPrice } = useLaunchesWithStats(chainConfig);
  const ruggedIds = useRuggedLaunchIds(chainConfig);

  const [tab, setTab] = useState<"projects" | "builders">("projects");
  const [page, setPage] = useState(0);

  const rankedProjects = useMemo(() => [...launches].sort((a, b) => b.trendingScore - a.trendingScore), [launches]);
  const builderRows = useMemo(() => buildBuilderRows(launches, ruggedIds), [launches, ruggedIds]);

  const pageCount = Math.max(1, Math.ceil(rankedProjects.length / PROJECTS_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleProjects = rankedProjects.slice(currentPage * PROJECTS_PAGE_SIZE, currentPage * PROJECTS_PAGE_SIZE + PROJECTS_PAGE_SIZE);

  if (!chainConfig) return notFound();

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-32 pb-16">
        <div className="text-center mb-8">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-steel mb-2">Ranked by trending score</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98] inline-flex items-center gap-2.5">
            <Trophy size={30} className="text-award-gold" /> Leaderboard
          </h1>
          <p className="text-muted text-sm mt-2">
            Projects ranked by volume, trades, ATH market cap &amp; holders — builders ranked by their cumulative track record.
          </p>
        </div>

        <div className="flex justify-center gap-2 mb-6">
          <button
            onClick={() => setTab("projects")}
            className={`px-4 py-2 text-xs font-bold uppercase tracking-wide rounded-full border transition-colors ${
              tab === "projects" ? "bg-grad-chrome text-[#06110B] border-transparent" : "border-line text-muted hover:text-chrome hover:border-silver/50"
            }`}
          >
            Projects
          </button>
          <button
            onClick={() => setTab("builders")}
            className={`px-4 py-2 text-xs font-bold uppercase tracking-wide rounded-full border transition-colors ${
              tab === "builders" ? "bg-grad-chrome text-[#06110B] border-transparent" : "border-line text-muted hover:text-chrome hover:border-silver/50"
            }`}
          >
            Builders
          </button>
        </div>

        {isLoading && <SkeletonRows rows={8} />}

        {!isLoading && tab === "projects" && (
          rankedProjects.length === 0 ? (
            <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
              <p className="text-muted">No projects yet — be the first launch on the board.</p>
            </div>
          ) : (
            <>
              <Reveal className="border border-line rounded-panel bg-grad-panel overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-muted border-b border-line">
                      <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold">#</th>
                      <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold">Project</th>
                      <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">ATH mcap</th>
                      <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">Volume</th>
                      <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">Holders</th>
                      <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">Burnt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleProjects.map((l, i) => {
                      const rank = currentPage * PROJECTS_PAGE_SIZE + i;
                      const athUsd = l.athMcapEth > 0 && wethUsdPrice ? l.athMcapEth * wethUsdPrice : null;
                      const volumeUsd = l.totalVolumeWeth > 0 && wethUsdPrice ? l.totalVolumeWeth * wethUsdPrice : null;
                      return (
                        <tr key={l.id} className="border-b border-line/50 last:border-0 transition-colors hover:bg-white/5">
                          <td className="px-4 py-3 text-muted">
                            {rank < 3 ? <Medal size={16} className={MEDAL_COLORS[rank]} /> : rank + 1}
                          </td>
                          <td className="px-4 py-3">
                            <a
                              href={tokenHref(chainConfig.slug, l.token_address, subdomain)}
                              className="hover:text-chrome transition-colors"
                            >
                              <span className="font-bold text-cream">{l.name}</span>{" "}
                              <span className="font-mono text-xs text-muted">${l.symbol}</span>
                            </a>
                            {l.version === 2 && (
                              <span className="ml-2 align-middle">
                                <V2Badge pairSymbol={l.pair_symbol ?? "ETH"} size="sm" />
                              </span>
                            )}
                            {ruggedIds.has(l.id) && (
                              <span
                                title={ruggedIds.get(l.id) ?? "Flagged as rugged"}
                                className="ml-2 inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-red-400 border border-red-400/40 bg-red-400/10 rounded-full px-1.5 py-0.5 align-middle"
                              >
                                <AlertTriangle size={10} /> Rugged
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-gold-lite">{athUsd != null ? formatUsd(athUsd) : "—"}</td>
                          <td className="px-4 py-3 text-right font-mono text-cream">{volumeUsd != null ? formatUsd(volumeUsd) : "—"}</td>
                          <td className="px-4 py-3 text-right font-mono text-cream">{l.holderCount.toLocaleString()}</td>
                          <td className="px-4 py-3 text-right font-mono text-burn">
                            <span className="inline-flex items-center gap-1 justify-end w-full">
                              <Flame size={12} /> {l.totalBurned.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Reveal>

              {pageCount > 1 && (
                <div className="flex items-center justify-between mt-4 text-xs text-muted">
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={currentPage === 0}
                    className="px-3 py-1.5 rounded-md border border-line hover:border-silver hover:text-chrome disabled:opacity-40 transition-colors"
                  >
                    Prev
                  </button>
                  <span>
                    Page {currentPage + 1} of {pageCount} · {rankedProjects.length.toLocaleString()} projects
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                    disabled={currentPage === pageCount - 1}
                    className="px-3 py-1.5 rounded-md border border-line hover:border-silver hover:text-chrome disabled:opacity-40 transition-colors"
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )
        )}

        {!isLoading && tab === "builders" && (
          builderRows.length === 0 ? (
            <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
              <p className="text-muted">No builders yet — be the first on the board.</p>
            </div>
          ) : (
            <Reveal className="border border-line rounded-panel bg-grad-panel overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-muted border-b border-line">
                    <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold">#</th>
                    <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold">Builder</th>
                    <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">Launches</th>
                    <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">
                      <span className="inline-flex items-center gap-1"><LineChart size={11} /> ATH (cum.)</span>
                    </th>
                    <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">
                      <span className="inline-flex items-center gap-1"><Droplet size={11} /> Volume (cum.)</span>
                    </th>
                    <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">
                      <span className="inline-flex items-center gap-1"><Users size={11} /> Holders (cum.)</span>
                    </th>
                    <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">Burnt (cum.)</th>
                  </tr>
                </thead>
                <tbody>
                  {builderRows.map((r, i) => {
                    const athUsd = r.athMcapEth > 0 && wethUsdPrice ? r.athMcapEth * wethUsdPrice : null;
                    const volumeUsd = r.totalVolumeWeth > 0 && wethUsdPrice ? r.totalVolumeWeth * wethUsdPrice : null;
                    return (
                      <tr key={r.creator} className="border-b border-line/50 last:border-0 transition-colors hover:bg-white/5">
                        <td className="px-4 py-3 text-muted">
                          {i < 3 ? <Medal size={16} className={MEDAL_COLORS[i]} /> : i + 1}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-cream">
                          {shortenAddress(r.creator)}
                          {r.hasRuggedLaunch && (
                            <span
                              title="Has at least one launch flagged as rugged"
                              className="ml-2 inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-red-400 border border-red-400/40 bg-red-400/10 rounded-full px-1.5 py-0.5 align-middle"
                            >
                              <AlertTriangle size={10} /> Rugged
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-ignite-lite font-mono text-right">{r.launchCount}</td>
                        <td className="px-4 py-3 text-right font-mono text-gold-lite">{athUsd != null ? formatUsd(athUsd) : "—"}</td>
                        <td className="px-4 py-3 text-right font-mono text-cream">{volumeUsd != null ? formatUsd(volumeUsd) : "—"}</td>
                        <td className="px-4 py-3 text-right font-mono text-cream">{r.holderCount.toLocaleString()}</td>
                        <td className="px-4 py-3 text-right font-mono text-burn">
                          <span className="inline-flex items-center gap-1 justify-end w-full">
                            <Flame size={12} /> {r.totalBurned.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Reveal>
          )
        )}
      </main>
    </PageChrome>
  );
}
