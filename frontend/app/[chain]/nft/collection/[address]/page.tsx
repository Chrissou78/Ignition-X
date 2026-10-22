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
import { useAccount, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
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
  // Collections deployed before mint modes existed have no mintMode() at all,
  // so this read reverts for them — undefined therefore has to mean Ordered,
  // which is exactly how those collections behave.
  const { data: onChainMintMode } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "mintMode", chainId: chainConfig.chainId,
  });

  const maxSupply = (onChainMaxSupply as bigint | undefined) ?? (collection ? BigInt(collection.max_supply) : 0n);
  const mintPrice = (onChainMintPrice as bigint | undefined) ?? (collection ? BigInt(collection.mint_price) : 0n);
  const maxPerWallet = (onChainMaxPerWallet as bigint | undefined) ?? (collection ? BigInt(collection.max_per_wallet) : 0n);
  const minted = (totalMinted as bigint | undefined) ?? 0n;
  const soldOut = maxSupply > 0n && minted >= maxSupply;
  const walletCapReached = maxPerWallet > 0n && (mintedByWallet as bigint | undefined ?? 0n) >= maxPerWallet;
  const mintMode = Number((onChainMintMode as number | undefined) ?? 0);
  const isRandomMint = mintMode === 1;
  const isPremint = mintMode === 2;
  const isCreator = Boolean(sender && collection?.creator && sender.toLowerCase() === collection.creator.toLowerCase());

  const [quantity, setQuantity] = useState(1);
  const { writeContractAsync, isPending: isMinting } = useWriteContractOnChain();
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

  // Random-mode mints cost a variable amount of gas — the id draw writes a
  // pool slot that may or may not have been written before, a ~17k swing per
  // token (83.4k vs 100.5k measured), and which slot it hits depends on
  // block.prevrandao. So an estimate taken now can be too low for the block
  // the tx actually lands in: the first live test run died out of gas on its
  // 5th mint that way. Sending a worst-case limit instead of an estimate is
  // the fix; unused gas is refunded, so an over-estimate costs the buyer
  // nothing beyond a scarier "max fee" in their wallet.
  function randomMintGas(qty: number): bigint {
    return 60_000n + BigInt(qty) * 120_000n;
  }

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
        ...(isRandomMint ? { gas: randomMintGas(quantity) } : {}),
      });
      setMintHash(hash);
    } catch (err: any) {
      setMintError(err?.shortMessage ?? "Mint failed");
    }
  }

  // Premint mode's creator-only, free path. Deliberately a separate handler
  // rather than a flag on handleMint: it's a different contract function with
  // no msg.value, and mixing the two risks sending ETH into a free mint.
  async function handlePremint() {
    if (!collectionAddress || !chainConfig) return;
    setMintError(null);
    try {
      const hash = await writeContractAsync({
        address: collectionAddress,
        abi: launchNFTAbi,
        functionName: "premint",
        args: [BigInt(quantity)],
        chainId: chainConfig.chainId,
      });
      setMintHash(hash);
    } catch (err: any) {
      setMintError(err?.shortMessage ?? "Premint failed");
    }
  }

  // A large supply won't fit one transaction's gas budget, so premint is
  // called in batches — this is the biggest batch we suggest per tx.
  const PREMINT_BATCH = 25;
  const remainingToPremint = maxSupply > minted ? Number(maxSupply - minted) : 0;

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
                    <Image src={collection.cover_image_url} alt={collection.symbol} width={80} height={80} className="object-cover w-full h-full" />
                  ) : (
                    <span className="font-display font-black text-lg text-ignite">{collection.symbol.slice(0, 2)}</span>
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
                      <a href={withProtocol(collection.nft_collection_metadata.website_url)} target="_blank" rel="noreferrer" className="text-ignite hover:underline">Website</a>
                    )}
                    {collection.nft_collection_metadata?.twitter_url && (
                      <a href={withProtocol(collection.nft_collection_metadata.twitter_url)} target="_blank" rel="noreferrer" className="text-ignite hover:underline">X</a>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Panel className="sm:col-span-2">
                  <div className="grid grid-cols-3 gap-3 text-xs mb-3">
                    <Stat label="Minted" value={`${minted.toString()} / ${maxSupply.toString()}`} />
                    <Stat label={isPremint ? "Mint" : "Mint price"} value={isPremint ? "Premint" : `${formatEther(mintPrice)} ETH`} />
                    <Stat label="Royalty" value={`${(collection.royalty_bps / 100).toFixed(1)}%`} />
                  </div>
                  <div className="h-1.5 rounded-full bg-bg/70 border border-line/60 overflow-hidden mb-4">
                    <div
                      className="h-full bg-grad-chrome transition-[width] duration-700 ease-out"
                      style={{ width: `${maxSupply > 0n ? Math.min(100, Number((minted * 100n) / maxSupply)) : 0}%` }}
                    />
                  </div>

                  {soldOut ? (
                    <p className="text-sm text-gold font-bold text-center py-2">
                      {isPremint ? "Fully minted — browse the marketplace to buy" : "Sold out"}
                    </p>
                  ) : !sender ? (
                    <p className="text-sm text-muted text-center py-2">
                      {isPremint ? "This collection has no public mint." : "Connect your wallet to mint."}
                    </p>
                  ) : isPremint ? (
                    isCreator ? (
                      <div className="space-y-2">
                        <div className="flex items-center gap-3">
                          <input
                            type="number"
                            min={1}
                            max={remainingToPremint}
                            value={quantity}
                            onChange={(e) => setQuantity(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                            className="w-20 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                          />
                          <Button onClick={handlePremint} disabled={isMinting || mintReceipt.isLoading}>
                            {isMinting || mintReceipt.isLoading ? "Minting…" : `Mint ${quantity} to your wallet`}
                          </Button>
                        </div>
                        <p className="text-[11px] text-muted">
                          {remainingToPremint} left to mint — free, but each transaction costs gas, so mint in batches of
                          about {PREMINT_BATCH}. List them on the marketplace when you&rsquo;re done.
                        </p>
                      </div>
                    ) : (
                      <p className="text-sm text-muted text-center py-2">
                        No public mint for this collection — the whole supply is the creator&rsquo;s, sold on the
                        marketplace.
                      </p>
                    )
                  ) : walletCapReached ? (
                    <p className="text-sm text-muted text-center py-2">You&rsquo;ve reached the per-wallet mint cap for this collection.</p>
                  ) : (
                    <div className="space-y-2">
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
                      {isRandomMint && (
                        <p className="text-[11px] text-muted">
                          Random mint — you get whichever ids are still unclaimed, drawn on-chain, not the next in line.
                        </p>
                      )}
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
                    className="text-xs font-mono text-ignite hover:underline break-all"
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
      className="block rounded-lg border border-line overflow-hidden bg-bg-2 hover:border-silver transition-colors"
    >
      <div className="aspect-square bg-bg-2 grid place-items-center">
        {imageUrl ? (
          <Image src={imageUrl} alt={`#${token.token_id}`} width={150} height={150} className="object-cover w-full h-full" />
        ) : (
          <span className="text-muted text-xs">#{token.token_id}</span>
        )}
      </div>
      <div className="px-2 py-1 text-[10px] text-muted">#{token.token_id}</div>
    </a>
  );
}
