"use client";

import Image from "next/image";
import { formatEther } from "viem";
import { ImageIcon } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { NftCollectionListRow } from "@/lib/nftApi";
import { withProtocol } from "@/lib/format";
import { nftCollectionHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

// Mirrors TokenCard's shape (cover art, name/symbol, footer stats, mint
// progress bar) but for a fixed-price-mint collection instead of a bonding
// curve — mint progress is a plain linear fraction (minted / maxSupply),
// no convexity to account for.
export function NFTCollectionCard({ chain, collection }: { chain: ChainUiConfig; collection: NftCollectionListRow }) {
  const subdomain = useSubdomain();
  const coverUrl = collection.cover_image_url;
  const bannerUrl = collection.nft_collection_metadata?.banner_url;
  const maxSupply = Number(collection.max_supply);
  const mintPct = maxSupply > 0 ? Math.min(100, (collection.minted_count / maxSupply) * 100) : 0;
  const soldOut = maxSupply > 0 && collection.minted_count >= maxSupply;

  return (
    <a
      href={nftCollectionHref(chain.slug, collection.collection_address, subdomain)}
      className="group flex gap-3 p-3 bg-grad-panel border border-line rounded-panel relative overflow-hidden transition-all duration-150 hover:-translate-y-0.5 hover:border-green hover:shadow-greenGlow"
      style={
        bannerUrl
          ? {
              backgroundImage: `linear-gradient(rgba(8,16,10,0.82), rgba(8,16,10,0.92)), url(${withProtocol(bannerUrl)})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }
          : undefined
      }
    >
      {soldOut && (
        <span className="absolute top-2.5 right-3 text-[9px] font-bold text-gold border border-gold rounded px-1 py-px">
          SOLD OUT
        </span>
      )}

      <div className="w-[70px] h-[70px] shrink-0 rounded-xl overflow-hidden bg-bg-2 border border-line grid place-items-center">
        {coverUrl ? (
          <Image src={coverUrl} alt={collection.symbol} width={70} height={70} className="object-cover w-full h-full" unoptimized />
        ) : (
          <ImageIcon size={24} className="text-muted" />
        )}
      </div>

      <div className="min-w-0 flex-1 flex flex-col">
        <div className="text-[10.5px] text-muted truncate">
          {collection.creator.slice(0, 6)}…{collection.creator.slice(-4)}
        </div>
        <div className="font-bold text-[14.5px] truncate">
          {collection.name} <span className="text-muted font-mono text-[11.5px] font-bold">${collection.symbol}</span>
        </div>
        {collection.description && (
          <p className="text-[11.5px] text-cream/80 leading-tight line-clamp-2 mt-0.5">{collection.description}</p>
        )}

        <div className="mt-auto pt-2 flex items-center gap-2.5 text-[11.5px]">
          <span className="text-green font-bold font-mono">
            {Number(formatEther(BigInt(collection.mint_price))).toFixed(4)} ETH mint
          </span>
          {collection.floor_price && (
            <span className="text-gold font-bold font-mono">
              Floor {Number(formatEther(BigInt(collection.floor_price))).toFixed(4)} ETH
            </span>
          )}
          <span className="ml-auto text-muted text-[10.5px]">
            {collection.minted_count}/{maxSupply || "∞"}
          </span>
        </div>

        <div className="mt-1.5 h-1 rounded-full bg-bg/70 border border-line/60 overflow-hidden">
          <div className="h-full bg-grad-green transition-[width] duration-700 ease-out" style={{ width: `${mintPct}%` }} />
        </div>
      </div>
    </a>
  );
}
