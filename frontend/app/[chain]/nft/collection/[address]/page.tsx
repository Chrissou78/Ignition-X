"use client";

// Mirrors app/[chain]/token/[address]/page.tsx's shape: header, mint/buy
// panel, then a grid of the collection's tokens — simplified relative to
// the token launchpad's page (no price chart/trades table, since a fixed-
// price mint + resale marketplace has no continuous price feed the way a
// bonding-curve pool does).
import { useEffect, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import { formatEther, parseEther } from "viem";
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { launchNFTAbi } from "@/config/abis";
import { getNftCollection, getNftTokens, NftTokenRow } from "@/lib/nftApi";
import { withProtocol, formatUsd } from "@/lib/format";
import { nftCollectionHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { AdminGate } from "@/components/AdminGate";
import { RewardsPanel } from "@/components/nft/RewardsPanel";
import { MetadataControls } from "@/components/nft/MetadataControls";

export default function NFTCollectionPage() {
  const params = useParams<{ chain: string; address: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const subdomain = useSubdomain();
  const { address: sender } = useAccount();
  const collectionAddress = params.address as `0x${string}`;

  const { data: collection, isLoading, refetch: refetchCollection } = useQuery({
    queryKey: ["nftCollection", chainConfig.slug, collectionAddress],
    queryFn: () => getNftCollection(chainConfig, collectionAddress),
  });

  const { data: tokens, refetch: refetchTokens } = useQuery({
    queryKey: ["nftTokens", collection?.id],
    queryFn: () => getNftTokens(collection!.id),
    enabled: !!collection,
  });

  // Live on-chain reads — the true source of truth for anything
  // time-sensitive (mint progress, price), same "on-chain wins" philosophy
  // as the token launchpad's merged metadata.
  const { data: totalMinted, refetch: refetchMinted } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "totalMinted", chainId: chainConfig.chainId,
  });
  const { data: onChainMaxSupply } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "maxSupply", chainId: chainConfig.chainId,
  });
  const { data: onChainMintPrice } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "mintPrice", chainId: chainConfig.chainId,
  });
  const { data: onChainMaxPerWallet } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "maxPerWallet", chainId: chainConfig.chainId,
  });
  const { data: mintedByWallet, refetch: refetchMintedByWallet } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "mintedBy",
    args: sender ? [sender] : undefined, chainId: chainConfig.chainId, query: { enabled: !!sender },
  });

  const maxSupply = (onChainMaxSupply as bigint | undefined) ?? (collection ? BigInt(collection.max_supply) : 0n);
  const mintPrice = (onChainMintPrice as bigint | undefined) ?? (collection ? BigInt(collection.mint_price) : 0n);
  const maxPerWallet = (onChainMaxPerWallet as bigint | undefined) ?? (collection ? BigInt(collection.max_per_wallet) : 0n);
  const minted = (totalMinted as bigint | undefined) ?? 0n;
  const soldOut = maxSupply > 0n && minted >= maxSupply;
  const walletCapReached = maxPerWallet > 0n && (mintedByWallet as bigint | undefined ?? 0n) >= maxPerWallet;

  const [quantity, setQuantity] = useState(1);
  const { writeContractAsync, isPending: isMinting } = useWriteContract();
  const [mintHash, setMintHash] = useState<`0x${string}` | undefined>();
  const mintReceipt = useWaitForTransactionReceipt({ hash: mintHash, query: { enabled: !!mintHash } });
  const [mintError, setMintError] = useState<string | null>(null);

  useEffect(() => {
    if (!mintReceipt.data) return;
    refetchMinted();
    refetchMintedByWallet();
    refetchTokens();
    setMintHash(undefined);
  }, [mintReceipt.data]);

  async function handleMint() {
    if (!collectionAddress || !chainConfig) return;
    setMintError(null);
    try {
      const hash = await writeContractAsync({
        address: collectionAddress,
        abi: launchNFTAbi,
        functionName: "mint",
        args: [BigInt(quantity)],
        value: mintPrice * BigInt(quantity),
        chainId: chainConfig.chainId,
      });
      setMintHash(hash);
    } catch (err: any) {
      setMintError(err?.shortMessage ?? "Mint failed");
    }
  }

  const bannerUrl = collection?.nft_collection_metadata?.banner_url;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        {/* Admin-gated during development — remove once the NFT launchpad is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="The NFT launchpad is admin-only for now, while it's still in dev/test — sign to confirm access.">
          {isLoading ? (
            <p className="text-muted text-sm">Loading…</p>
          ) : !collection ? (
            <p className="text-muted text-sm text-center">Collection not found.</p>
          ) : (
            <>
              {bannerUrl && (
                <div
                  className="h-40 rounded-panel border border-line bg-cover bg-center"
                  style={{ backgroundImage: `url(${withProtocol(bannerUrl)})` }}
                />
              )}

              <div className="flex items-start gap-4">
                <div className="w-20 h-20 shrink-0 rounded-xl overflow-hidden bg-bg-2 border border-line grid place-items-center">
                  {collection.cover_image_url ? (
                    <Image src={collection.cover_image_url} alt={collection.symbol} width={80} height={80} className="object-cover w-full h-full" unoptimized />
                  ) : (
                    <span className="font-display font-black text-lg text-green">{collection.symbol.slice(0, 2)}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h1 className="font-display font-black uppercase text-2xl truncate">
                    {collection.name} <span className="text-muted font-mono text-base">${collection.symbol}</span>
                  </h1>
                  <p className="text-xs text-muted mt-1">
                    by {collection.creator.slice(0, 6)}…{collection.creator.slice(-4)} · {collectionAddress.slice(0, 6)}…{collectionAddress.slice(-4)}
                  </p>
                  {collection.description && <p className="text-sm text-cream/80 mt-2">{collection.description}</p>}
                  <div className="flex gap-3 mt-2 text-xs">
                    {collection.nft_collection_metadata?.website_url && (
                      <a href={withProtocol(collection.nft_collection_metadata.website_url)} target="_blank" rel="noreferrer" className="text-green hover:underline">Website</a>
                    )}
                    {collection.nft_collection_metadata?.twitter_url && (
                      <a href={withProtocol(collection.nft_collection_metadata.twitter_url)} target="_blank" rel="noreferrer" className="text-green hover:underline">X</a>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Panel className="sm:col-span-2">
                  <div className="grid grid-cols-3 gap-3 text-xs mb-3">
                    <Stat label="Minted" value={`${minted.toString()} / ${maxSupply.toString()}`} />
                    <Stat label="Mint price" value={`${formatEther(mintPrice)} ETH`} />
                    <Stat label="Royalty" value={`${(collection.royalty_bps / 100).toFixed(1)}%`} />
                  </div>
                  <div className="h-1.5 rounded-full bg-bg/70 border border-line/60 overflow-hidden mb-4">
                    <div
                      className="h-full bg-grad-green transition-[width] duration-700 ease-out"
                      style={{ width: `${maxSupply > 0n ? Math.min(100, Number((minted * 100n) / maxSupply)) : 0}%` }}
                    />
                  </div>

                  {soldOut ? (
                    <p className="text-sm text-gold font-bold text-center py-2">Sold out</p>
                  ) : !sender ? (
                    <p className="text-sm text-muted text-center py-2">Connect your wallet to mint.</p>
                  ) : walletCapReached ? (
                    <p className="text-sm text-muted text-center py-2">You&rsquo;ve reached the per-wallet mint cap for this collection.</p>
                  ) : (
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={1}
                        value={quantity}
                        onChange={(e) => setQuantity(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                        className="w-20 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                      />
                      <Button onClick={handleMint} disabled={isMinting || mintReceipt.isLoading}>
                        {isMinting || mintReceipt.isLoading ? "Minting…" : `Mint for ${formatEther(mintPrice * BigInt(quantity))} ETH`}
                      </Button>
                    </div>
                  )}
                  {mintError && <p className="text-xs text-red-400 mt-2">{mintError}</p>}
                </Panel>

                <Panel>
                  <div className="text-xs text-muted mb-1">Contract</div>
                  <a
                    href={`${chainConfig.explorerUrl}/address/${collectionAddress}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-mono text-green hover:underline break-all"
                  >
                    {collectionAddress}
                  </a>
                </Panel>
              </div>

              <div>
                <h2 className="font-display font-bold uppercase text-lg mb-3">Tokens</h2>
                {!tokens || tokens.length === 0 ? (
                  <p className="text-muted text-sm">No tokens minted yet.</p>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                    {tokens.map((t) => (
                      <TokenThumb key={t.token_id} chain={chainConfig} collectionAddress={collectionAddress} collection={collection} token={t} subdomain={subdomain} />
                    ))}
                  </div>
                )}
              </div>

              <MetadataControls
                chain={chainConfig}
                collectionAddress={collectionAddress}
                deployer={collection.creator}
                currentBaseUri={collection.base_uri}
                onChanged={() => {
                  refetchCollection();
                  refetchTokens();
                }}
              />

              {chainConfig.nftRevenueDistributorAddress && (
                <div>
                  <h2 className="font-display font-bold uppercase text-lg mb-3">Rewards</h2>
                  <RewardsPanel
                    chain={chainConfig}
                    collectionAddress={collectionAddress}
                    ownedTokenIds={
                      sender ? (tokens ?? []).filter((t) => t.owner.toLowerCase() === sender.toLowerCase()).map((t) => t.token_id) : []
                    }
                  />
                </div>
              )}
            </>
          )}
        </AdminGate>
      </main>
    </PageChrome>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="font-mono text-text">{value}</div>
    </div>
  );
}

function TokenThumb({
  chain, collectionAddress, collection, token, subdomain,
}: {
  chain: ReturnType<typeof getChainConfig>;
  collectionAddress: string;
  collection: { cover_image_url: string | null; symbol: string };
  token: NftTokenRow;
  subdomain: string;
}) {
  const imageUrl = token.image_url ?? collection.cover_image_url;
  return (
    <a
      href={`${nftCollectionHref(chain!.slug, collectionAddress, subdomain)}/${token.token_id}`}
      className="block rounded-lg border border-line overflow-hidden bg-bg-2 hover:border-green transition-colors"
    >
      <div className="aspect-square bg-bg-2 grid place-items-center">
        {imageUrl ? (
          <Image src={imageUrl} alt={`#${token.token_id}`} width={150} height={150} className="object-cover w-full h-full" unoptimized />
        ) : (
          <span className="text-muted text-xs">#{token.token_id}</span>
        )}
      </div>
      <div className="px-2 py-1 text-[10px] text-muted">#{token.token_id}</div>
    </a>
  );
}
