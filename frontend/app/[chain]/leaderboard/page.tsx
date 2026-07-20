// frontend/app/[chain]/leaderboard/page.tsx
"use client";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { getChainConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";

function shortenAddress(a: string) { return `${a.slice(0, 6)}…${a.slice(-4)}`; }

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

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-3xl mx-auto px-4 pt-32 pb-16">
        <h1 className="font-display font-black uppercase text-2xl mb-6">🏹 Builder Leaderboard</h1>
        {isLoading && <p className="text-muted">Loading…</p>}
        <div className="border border-line rounded-panel bg-grad-panel overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-muted border-b border-line">
              <th className="px-4 py-3">#</th><th className="px-4 py-3">Builder</th><th className="px-4 py-3">Launches</th><th className="px-4 py-3">Tokens burned</th>
            </tr></thead>
            <tbody>
              {rows?.filter((r) => !!r.creator).map((r, i) => (
                <tr key={r.creator} className="border-b border-line/50 last:border-0">
                  <td className="px-4 py-3 text-muted">{i + 1}</td>
                  <td className="px-4 py-3 font-mono text-xs">{shortenAddress(r.creator)}</td>
                  <td className="px-4 py-3 text-green-lite font-mono">{r.launch_count}</td>
                  <td className="px-4 py-3 text-burn font-mono">🔥 {Number(r.total_burned).toLocaleString(undefined, { maximumFractionDigits: 0 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </PageChrome>
  );
}
