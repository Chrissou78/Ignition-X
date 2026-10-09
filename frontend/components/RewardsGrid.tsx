"use client";

import { useQuery } from "@tanstack/react-query";
import { Gift, Zap, Trophy, ArrowRight } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { callWithIncludeV2, isV2EnabledAnywhere } from "@/lib/v2/listing";
import { Reveal } from "@/components/ui/Reveal";
import { Button } from "@/components/ui/Button";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

function shortenAddress(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

interface LeaderboardRow {
  creator: string;
  launch_count: number;
  total_burned: number;
}

/// The rewards teaser — mirrors the mockup's 3-card .rgrid (xl card + two
/// side cards), but with the fabricated "$126,412 paid to holders" / weekly
/// pool numbers replaced by either honest qualitative copy or real data
/// (the "top earners" slot reuses the same builder-leaderboard RPC as
/// /leaderboard, just capped to 3 rows).
export function RewardsGrid({ chain }: { chain: ChainUiConfig }) {
  const subdomain = useSubdomain();

  const { data: rows } = useQuery({
    queryKey: ["builderLeaderboardTop3", chain.slug],
    queryFn: async () => {
      // With V2 on the tile counts V2 builders too (never a launch still in stealth: the SQL leaves those out).
      const { data, error } = await callWithIncludeV2(
        (extra) => supabase.rpc("get_builder_leaderboard", { p_chain_slug: chain.slug, p_limit: 3, ...extra }),
        isV2EnabledAnywhere(),
      );
      if (error) throw error;
      return (data ?? []) as LeaderboardRow[];
    },
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr_1fr] gap-4">
      <Reveal
        className="rounded-panel border border-gold/30 p-6"
        style={{ background: "linear-gradient(135deg, rgba(201,208,214,.1), rgba(58,168,255,.06)), rgba(18,22,27,.92)" }}
      >
        <Gift className="mb-3 text-gold" size={26} strokeWidth={2} />
        <h4 className="font-display font-bold uppercase text-xl mb-2">The house pays you back</h4>
        <p className="text-sm text-muted mb-5">
          Every LP fee splits on-chain between burning supply and the staking pool — no discretionary cut sits in the middle.
          Hold coins launched here, stake them, and your share of the pool grows with every trade.
        </p>
        <Button href={featureHref("stake", chain.slug, subdomain)} variant="gold">
          Stake and earn <ArrowRight size={15} />
        </Button>
      </Reveal>

      <Reveal delayMs={100} className="rounded-panel border border-line bg-grad-panel p-6">
        <Zap className="mb-3 text-ignite" size={26} strokeWidth={2} />
        <h4 className="font-display font-bold uppercase text-xl mb-2">Every launch, its own pool</h4>
        <p className="text-sm text-muted">
          Rewards aren't platform-wide — each token spins up its own dedicated staking pool, funded only by that token's own
          trading fees. Pick a coin on the board, stake it, and your cut compounds directly from its activity.
        </p>
      </Reveal>

      <Reveal delayMs={200} className="rounded-panel border border-line bg-grad-panel p-6">
        <Trophy className="mb-3 text-gold" size={26} strokeWidth={2} />
        <h4 className="font-display font-bold uppercase text-xl mb-3">Top builders</h4>
        <div className="grid gap-2">
          {!rows?.length && <p className="text-xs text-muted">No launches yet.</p>}
          {rows?.filter((r) => !!r.creator).map((r, i) => (
            <div key={r.creator} className="flex items-center gap-2.5 text-sm">
              <span className="w-6 h-6 grid place-items-center rounded-md bg-panel-2 text-gold font-mono font-bold text-xs">{i + 1}</span>
              <span className="font-mono text-cream/90">{shortenAddress(r.creator)}</span>
              <span className="ml-auto text-ignite font-bold font-mono text-xs">{r.launch_count} launched</span>
            </div>
          ))}
        </div>
        <a href={featureHref("leaderboard", chain.slug, subdomain)} className="inline-flex items-center gap-1 mt-4 text-xs font-bold text-ignite hover:underline">
          Full leaderboard <ArrowRight size={12} />
        </a>
      </Reveal>
    </div>
  );
}
