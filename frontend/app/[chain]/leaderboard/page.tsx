// frontend/app/[chain]/leaderboard/page.tsx
"use client";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { getChainConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";

function shortenAddress(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

const MEDALS = ["🥇", "🥈", "🥉"];

interface LeaderboardRow {
  creator: string;
  launch_count: number;
  total_burned: number;
}

export default function LeaderboardPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);

  const { data: rows, isLoading } = useQuery({
    queryKey: ["builderLeaderboard", chainConfig?.slug],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_builder_leaderboard", { p_chain_slug: chainConfig!.slug, p_limit: 50 });
      if (error) throw error;
      return (data ?? []) as LeaderboardRow[];
    },
    enabled: !!chainConfig,
  });

  if (!chainConfig) return notFound();

  const filtered = rows?.filter((r) => !!r.creator) ?? [];

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-3xl mx-auto px-4 pt-32 pb-16">
        <div className="text-center mb-8">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Ranked by launches</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">🏹 Builder Leaderboard</h1>
          <p className="text-muted text-sm mt-2">Who's shipped the most fair launches on {chainConfig.name}.</p>
        </div>

        {isLoading && <p className="text-muted">Loading…</p>}

        {!isLoading && filtered.length === 0 && (
          <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
            <p className="text-muted">No launches yet — be the first builder on the board.</p>
          </div>
        )}

        {filtered.length > 0 && (
          <Reveal className="border border-line rounded-panel bg-grad-panel overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted border-b border-line">
                  <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold">#</th>
                  <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold">Builder</th>
                  <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">Launches</th>
                  <th className="px-4 py-3 text-[10.5px] uppercase tracking-wide font-bold text-right">Tokens burned</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r, i) => (
                  <tr key={r.creator} className="border-b border-line/50 last:border-0 transition-colors hover:bg-green/5">
                    <td className="px-4 py-3 text-muted">{i < 3 ? MEDALS[i] : i + 1}</td>
                    <td className="px-4 py-3 font-mono text-xs text-cream">{shortenAddress(r.creator)}</td>
                    <td className="px-4 py-3 text-green-lite font-mono text-right">{r.launch_count}</td>
                    <td className="px-4 py-3 text-burn font-mono text-right">🔥 {Number(r.total_burned).toLocaleString(undefined, { maximumFractionDigits: 0 })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Reveal>
        )}
      </main>
    </PageChrome>
  );
}
