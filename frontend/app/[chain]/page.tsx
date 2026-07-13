"use client";

import { useState, useRef } from "react";
import { notFound, useParams } from "next/navigation";
import { useVirtualizer } from "@tanstack/react-virtual";
import { getChainConfig } from "@/config/chains";
import { useLaunches } from "@/hooks/useLaunches";
import { TokenCard } from "@/components/TokenCard";

export default function ChainListingPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);

  if (!chainConfig) return notFound();

  const { data: launches, isLoading, isError } = useLaunches(chainConfig);
  const parentRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: launches?.length ?? 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 96,
    overscan: 8,
  });

  return (
    <main style={{ maxWidth: 960, margin: "0 auto", padding: "24px 16px" }}>
      <header style={{ marginBottom: 24 }}>
        <h1 style={{ fontSize: 24, fontWeight: 700 }}>{chainConfig.name}</h1>
      </header>

      {isLoading && <p>Loading launches…</p>}
      {isError && <p role="alert">Couldn't reach Supabase. Check your env vars and RLS policies.</p>}

      {launches && launches.length === 0 && <p>No tokens launched on this chain yet.</p>}

      {launches && launches.length > 0 && (
        <div ref={parentRef} style={{ height: "70vh", overflow: "auto", border: "1px solid #222" }}>
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const launch = launches[virtualRow.index];
              return (
                <div
                  key={launch.id}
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
    </main>
  );
}
