"use client";

// Single-NFT view — no direct mirror elsewhere in the codebase. Shows the
// token's image/owner/mint price, its current marketplace listing (if any)
// with buy/list/offer actions, and full transfer history.
import { useEffect, useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import { formatEther, parseEther } from "viem";
import { useAccount, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { getChainConfig } from "@/config/chains";
import { launchNFTAbi, nftMarketplaceAbi } from "@/config/abis";
import { getNftCollection, getNftTokens, getActiveListingsForCollection, getNftTransferHistory } from "@/lib/nftApi";
import { TimeAgo } from "@/components/TimeAgo";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { AdminGate } from "@/components/AdminGate";

export default function NFTTokenPage() {
  const params = useParams<{ chain: string; address: string; tokenId: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const { address: sender } = useAccount();
  const collectionAddress = params.address as `0x${string}`;
  const tokenId = params.tokenId;

  const { data: collection } = useQuery({
    queryKey: ["nftCollection", chainConfig.slug, collectionAddress],
    queryFn: () => getNftCollection(chainConfig, collectionAddress),
  });

  const { data: tokens, refetch: refetchTokens } = useQuery({
    queryKey: ["nftTokens", collection?.id],
    queryFn: () => getNftTokens(collection!.id),
    enabled: !!collection,
  });
  const token = tokens?.find((t) => t.token_id === tokenId);

  const { data: listings, refetch: refetchListings } = useQuery({
    queryKey: ["nftListings", collection?.id],
    queryFn: () => getActiveListingsForCollection(collection!.id),
    enabled: !!collection,
  });
  const listing = listings?.find((l) => l.token_id === tokenId);

  const { data: history } = useQuery({
    queryKey: ["nftTransferHistory", collection?.id, tokenId],
    queryFn: () => getNftTransferHistory(collection!.id, tokenId),
    enabled: !!collection,
  });

  const { data: onChainOwner, refetch: refetchOwner } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "ownerOf", args: [BigInt(tokenId)], chainId: chainConfig.chainId,
  });
  const owner = (onChainOwner as `0x${string}` | undefined) ?? token?.owner;
  const isOwner = !!sender && !!owner && sender.toLowerCase() === owner.toLowerCase();

  const { data: approvedAddress, refetch: refetchApproved } = useReadContract({
    address: collectionAddress, abi: launchNFTAbi, functionName: "getApproved", args: [BigInt(tokenId)], chainId: chainConfig.chainId,
    query: { enabled: isOwner },
  });
  const isApproved =
    !!chainConfig.nftMarketplaceAddress &&
    (approvedAddress as string | undefined)?.toLowerCase() === chainConfig.nftMarketplaceAddress.toLowerCase();

  const [listPriceEth, setListPriceEth] = useState("");
  const [offerAmountEth, setOfferAmountEth] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const receipt = useWaitForTransactionReceipt({ hash: txHash, query: { enabled: !!txHash } });

  useEffect(() => {
    if (!receipt.data) return;
    refetchOwner();
    refetchApproved();
    refetchListings();
    refetchTokens();
    setTxHash(undefined);
  }, [receipt.data]);

  async function run(fn: () => Promise<`0x${string}`>) {
    setActionError(null);
    try {
      const hash = await fn();
      setTxHash(hash);
    } catch (err: any) {
      setActionError(err?.shortMessage ?? "Transaction failed");
    }
  }

  const handleApprove = () =>
    run(() =>
      writeContractAsync({
        address: collectionAddress, abi: launchNFTAbi, functionName: "approve",
        args: [chainConfig.nftMarketplaceAddress as `0x${string}`, BigInt(tokenId)], chainId: chainConfig.chainId,
      })
    );

  const handleList = () => {
    let price: bigint;
    try { price = parseEther(listPriceEth.trim()); } catch { setActionError("Invalid price"); return; }
    if (price <= 0n) { setActionError("Price must be greater than 0"); return; }
    run(() =>
      writeContractAsync({
        address: chainConfig.nftMarketplaceAddress as `0x${string}`, abi: nftMarketplaceAbi, functionName: "list",
        args: [collectionAddress, BigInt(tokenId), price], chainId: chainConfig.chainId,
      })
    );
  };

  const handleCancelListing = () =>
    run(() =>
      writeContractAsync({
        address: chainConfig.nftMarketplaceAddress as `0x${string}`, abi: nftMarketplaceAbi, functionName: "cancelListing",
        args: [BigInt(listing!.listing_id)], chainId: chainConfig.chainId,
      })
    );

  const handleBuy = () =>
    run(() =>
      writeContractAsync({
        address: chainConfig.nftMarketplaceAddress as `0x${string}`, abi: nftMarketplaceAbi, functionName: "buy",
        args: [BigInt(listing!.listing_id)], value: BigInt(listing!.price), chainId: chainConfig.chainId,
      })
    );

  const handleOffer = () => {
    let amount: bigint;
    try { amount = parseEther(offerAmountEth.trim()); } catch { setActionError("Invalid amount"); return; }
    if (amount <= 0n) { setActionError("Amount must be greater than 0"); return; }
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 3600); // 7-day offer expiry
    run(() =>
      writeContractAsync({
        address: chainConfig.nftMarketplaceAddress as `0x${string}`, abi: nftMarketplaceAbi, functionName: "makeOffer",
        args: [collectionAddress, BigInt(tokenId), expiresAt], value: amount, chainId: chainConfig.chainId,
      })
    );
  };

  const imageUrl = token?.image_url ?? collection?.cover_image_url;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-2xl mx-auto px-4 pt-28 pb-16 space-y-6">
        {/* Admin-gated during development — remove once the NFT launchpad is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="The NFT launchpad is admin-only for now, while it's still in dev/test — sign to confirm access.">
          {!collection ? (
            <p className="text-muted text-sm text-center">Loading…</p>
          ) : (
            <>
              <div className="text-center">
                <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">
                  {collection.name} <span className="font-mono">${collection.symbol}</span>
                </div>
                <h1 className="font-display font-black uppercase text-2xl">Token #{tokenId}</h1>
              </div>

              <div className="aspect-square max-w-sm mx-auto rounded-panel border border-line overflow-hidden bg-bg-2 grid place-items-center">
                {imageUrl ? (
                  <Image src={imageUrl} alt={`#${tokenId}`} width={400} height={400} className="object-cover w-full h-full" />
                ) : (
                  <span className="text-muted text-sm">No image</span>
                )}
              </div>

              <Panel className="space-y-3">
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="text-muted">Owner</div>
                    <div className="font-mono text-text">{owner ? `${owner.slice(0, 6)}…${owner.slice(-4)}` : "—"}</div>
                  </div>
                  {token && (
                    <div>
                      <div className="text-muted">Minted for</div>
                      <div className="font-mono text-text">{formatEther(BigInt(token.minted_price))} ETH</div>
                    </div>
                  )}
                </div>

                {listing ? (
                  <div className="border-t border-line pt-3">
                    <div className="text-xs text-muted mb-1">Listed for</div>
                    <div className="font-mono text-lg font-bold text-gold mb-2">{formatEther(BigInt(listing.price))} ETH</div>
                    {isOwner ? (
                      <Button variant="ghost" onClick={handleCancelListing} disabled={isPending || receipt.isLoading}>
                        {isPending || receipt.isLoading ? "Cancelling…" : "Cancel listing"}
                      </Button>
                    ) : (
                      <Button onClick={handleBuy} disabled={isPending || receipt.isLoading}>
                        {isPending || receipt.isLoading ? "Buying…" : `Buy for ${formatEther(BigInt(listing.price))} ETH`}
                      </Button>
                    )}
                  </div>
                ) : isOwner ? (
                  <div className="border-t border-line pt-3">
                    <label className="text-xs text-muted block mb-1">List for sale (ETH)</label>
                    <div className="flex gap-2">
                      <input
                        type="text" inputMode="decimal" value={listPriceEth} onChange={(e) => setListPriceEth(e.target.value)}
                        placeholder="0.1" className="flex-1 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                      />
                      {isApproved ? (
                        <Button onClick={handleList} disabled={isPending || receipt.isLoading}>
                          {isPending || receipt.isLoading ? "Listing…" : "List"}
                        </Button>
                      ) : (
                        <Button variant="ghost" onClick={handleApprove} disabled={isPending || receipt.isLoading}>
                          {isPending || receipt.isLoading ? "Approving…" : "Approve marketplace"}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="border-t border-line pt-3">
                    <label className="text-xs text-muted block mb-1">Make an offer (ETH, expires in 7 days)</label>
                    <div className="flex gap-2">
                      <input
                        type="text" inputMode="decimal" value={offerAmountEth} onChange={(e) => setOfferAmountEth(e.target.value)}
                        placeholder="0.05" className="flex-1 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                      />
                      <Button onClick={handleOffer} disabled={isPending || receipt.isLoading}>
                        {isPending || receipt.isLoading ? "Sending…" : "Make offer"}
                      </Button>
                    </div>
                  </div>
                )}

                {actionError && <p className="text-xs text-red-400">{actionError}</p>}
              </Panel>

              <div>
                <h2 className="font-display font-bold uppercase text-sm mb-2">Transfer history</h2>
                {!history || history.length === 0 ? (
                  <p className="text-muted text-xs">No transfers yet.</p>
                ) : (
                  <div className="space-y-1">
                    {history.map((h, i) => (
                      <div key={i} className="flex justify-between text-xs font-mono border-b border-line/50 py-1.5">
                        <span>{h.from_address.slice(0, 6)}…{h.from_address.slice(-4)} → {h.to_address.slice(0, 6)}…{h.to_address.slice(-4)}</span>
                        <span className="text-muted"><TimeAgo iso={h.timestamp} /> ago</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </AdminGate>
      </main>
    </PageChrome>
  );
}
