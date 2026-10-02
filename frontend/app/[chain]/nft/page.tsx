"use client";

// NFT collections listing — mirrors app/[chain]/page.tsx's board section
// structurally, but simplified: no virtualization (collection counts are
// expected to stay far smaller than the token launchpad's for the
// foreseeable future — revisit with @tanstack/react-virtual if that stops
// being true), no bonding-curve-derived filters (new/graduating/graduated
// have no meaning for a fixed-price mint).
import { useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { Plus } from "lucide-react";
import { getChainConfig } from "@/config/chains";
import { useCollectionsWithStats } from "@/hooks/useCollectionsWithStats";
import { NFTCollectionCard } from "@/components/NFTCollectionCard";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Button } from "@/components/ui/Button";
import { AdminGate } from "@/components/AdminGate";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

export default function NFTCollectionsPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const { collections, isLoading } = useCollectionsWithStats(chainConfig);
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    if (!search.trim()) return collections;
    const q = search.trim().toLowerCase();
    return collections.filter(
      (c) => c.name.toLowerCase().includes(q) || c.symbol.toLowerCase().includes(q) || c.collection_address.toLowerCase() === q
    );
  }, [collections, search]);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        {/* Admin-gated during development — remove once the NFT launchpad is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="The NFT launchpad is admin-only for now, while it's still in dev/test — sign to confirm access.">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">NFT Launchpad</div>
              <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Collections</h1>
            </div>
            <div className="flex items-center gap-2">
              <Button href={featureHref("nft", chainConfig.slug, subdomain) + "/marketplace"} variant="ghost">
                Marketplace
              </Button>
              <Button href={featureHref("nft", chainConfig.slug, subdomain) + "/create"} variant="green">
                <Plus size={16} /> Create collection
              </Button>
            </div>
          </div>

          <input
            type="text"
            placeholder="Search name, ticker, or address…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-transparent border border-line rounded-full px-4 py-2 text-sm"
          />

          {isLoading ? (
            <p className="text-muted text-sm">Loading collections…</p>
          ) : filtered.length === 0 ? (
            <p className="text-muted text-sm text-center py-12">
              {search ? "No collections match your search." : "No collections launched yet — be the first."}
            </p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {filtered.map((c) => (
                <NFTCollectionCard key={c.collection_address} chain={chainConfig} collection={c} />
              ))}
            </div>
          )}
        </AdminGate>
      </main>
    </PageChrome>
  );
}
