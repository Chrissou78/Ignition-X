"use client";

import { useRef } from "react";
import { notFound, useParams } from "next/navigation";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getChainConfig } from "@/config/chains";
import { useLaunches } from "@/hooks/useLaunches";
import { TokenCard } from "@/components/TokenCard";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { ChainBadge } from "@/components/ChainBadge";
import { Button } from "@/components/ui/Button";

export default function ChainListingPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);

  if (!chainConfig) return notFound();

  const { data: launches, isLoading, isError } = useLaunches(chainConfig);
  const parentRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: launches?.length ?? 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 108,
    overscan: 8,
  });

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />

      <main className="max-w-5xl mx-auto px-4 pt-32 pb-16">
        <section className="text-center mb-14">
          <div className="flex justify-center mb-5">
            <ChainBadge chainName={chainConfig.name} />
          </div>
          <h1 className="font-display font-black text-4xl md:text-5xl mb-4">
            Launch. Trade. <span className="bg-grad-gold bg-clip-text text-transparent">Hold.</span>
          </h1>
          <p className="text-muted max-w-xl mx-auto mb-8">
            Fair-launch tokens on {chainConfig.name}, seeded with locked liquidity from block one.
          </p>
          <div className="flex justify-center gap-3">
            <Button href={`/${chainConfig.slug}/create`} variant="gold">
              Launch a token
            </Button>
            <Button href={`/${chainConfig.slug}/swap`} variant="ghost">
              Swap tokens
            </Button>
          </div>
        </section>

        <section>
          <h2 className="font-display font-bold text-2xl mb-6">Live launches</h2>

          {isLoading && <p className="text-muted">Loading launches…</p>}
          {isError && (
            <p role="alert" className="text-red-400">
              Couldn't reach Supabase. Check your env vars and RLS policies.
            </p>
          )}

          {launches && launches.length === 0 && (
            <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
              <p className="text-muted mb-4">No tokens launched on this chain yet.</p>
              <Button href={`/${chainConfig.slug}/create`} variant="gold" size="sm">
                Be the first
              </Button>
            </div>
          )}

          {launches && launches.length > 0 && (
            <div ref={parentRef} className="h-[70vh] overflow-auto">
              <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const launch = launches[virtualRow.index];
                  return (
                    <div
                      key={launch.id}
                      className="pb-3"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: virtualRow.size,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      <TokenCard chain={chainConfig} launch={launch} />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </main>
    </PageChrome>
  );
}
