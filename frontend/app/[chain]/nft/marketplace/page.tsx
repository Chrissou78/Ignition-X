"use client";

// Cross-collection marketplace browse — closest mirror is app/[chain]/
// page.tsx's grid, but flat across every active listing instead of per
// collection.
import { useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import { formatEther } from "viem";
import { getChainConfig } from "@/config/chains";
import { getAllActiveListings } from "@/lib/nftApi";
import { nftCollectionHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { compareChainRowsDesc } from "@/lib/chainOrder";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { AdminGate } from "@/components/AdminGate";

type SortKey = "recent" | "price-asc" | "price-desc";

export default function NFTMarketplacePage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const [sort, setSort] = useState<SortKey>("recent");

  const { data: listings, isLoading } = useQuery({
    queryKey: ["nftMarketplaceListings", chainConfig.slug],
    queryFn: () => getAllActiveListings(chainConfig),
    refetchInterval: 15000,
  });

  const sorted = useMemo(() => {
    if (!listings) return [];
    const rows = [...listings];
    if (sort === "price-asc") rows.sort((a, b) => (BigInt(a.price) < BigInt(b.price) ? -1 : 1));
    else if (sort === "price-desc") rows.sort((a, b) => (BigInt(a.price) > BigInt(b.price) ? -1 : 1));
    // Chain order, not timestamp order — see lib/chainOrder.ts.
    else rows.sort(compareChainRowsDesc);
    return rows;
  }, [listings, sort]);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        {/* Admin-gated during development — remove once the NFT launchpad is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="The NFT launchpad is admin-only for now, while it's still in dev/test — sign to confirm access.">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">NFT Launchpad</div>
              <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Marketplace</h1>
            </div>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              className="bg-transparent border border-line rounded px-3 py-1.5 text-sm"
            >
              <option value="recent" className="bg-bg">Recently listed</option>
              <option value="price-asc" className="bg-bg">Price: low to high</option>
              <option value="price-desc" className="bg-bg">Price: high to low</option>
            </select>
          </div>

          {isLoading ? (
            <p className="text-muted text-sm">Loading listings…</p>
          ) : sorted.length === 0 ? (
            <p className="text-muted text-sm text-center py-12">No active listings yet.</p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {sorted.map((l) => (
                <a
                  key={l.id}
                  href={`${nftCollectionHref(chainConfig.slug, l.nft_collections!.collection_address, subdomain)}/${l.token_id}`}
                  className="block rounded-lg border border-line overflow-hidden bg-grad-panel hover:border-green hover:-translate-y-0.5 transition-all"
                >
                  <div className="aspect-square bg-bg-2 grid place-items-center">
                    {l.nft_collections?.cover_image_url ? (
                      <Image src={l.nft_collections.cover_image_url} alt={l.nft_collections.symbol} width={200} height={200} className="object-cover w-full h-full" unoptimized />
                    ) : (
                      <span className="text-muted text-xs">#{l.token_id}</span>
                    )}
                  </div>
                  <div className="p-2">
                    <div className="text-[11px] text-muted truncate">{l.nft_collections?.name} #{l.token_id}</div>
                    <div className="font-mono text-sm font-bold text-gold">{formatEther(BigInt(l.price))} ETH</div>
                  </div>
                </a>
              ))}
            </div>
          )}
        </AdminGate>
      </main>
    </PageChrome>
  );
}
