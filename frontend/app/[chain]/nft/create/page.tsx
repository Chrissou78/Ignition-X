"use client";

// Mirrors app/[chain]/create/page.tsx's shape exactly: read on-chain
// factory params, upload cover art BEFORE the tx (it's embedded on-chain
// via baseURI-equivalent CollectionInfo, same reasoning as the token
// launchpad's logo), submit, decode CollectionLaunched from the receipt,
// then an optimistic off-chain metadata cache write, then a real
// navigation (create/nft pages can live on different subdomains).
import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { formatEther, parseEther, decodeEventLog } from "viem";
import { useAccount, useBalance, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { launchNFTFactoryAbi } from "@/config/abis";
import { uploadTokenMedia } from "@/lib/api";
import { saveNftCollectionMetadata } from "@/lib/nftApi";
import { supabase } from "@/lib/supabase";
import { useSubdomain } from "@/lib/subdomain-context";
import { nftCollectionHref } from "@/lib/routes";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ImagePicker } from "@/components/ImagePicker";
import { AdminGate } from "@/components/AdminGate";

function useCooldownLabel(lastLaunchAt: bigint | undefined, cooldown: bigint | undefined) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  if (lastLaunchAt === undefined || cooldown === undefined) return { active: false, label: "" };
  const remaining = Number(lastLaunchAt) + Number(cooldown) - now;
  if (remaining <= 0) return { active: false, label: "" };
  return { active: true, label: `${Math.floor(remaining / 60)}m ${remaining % 60}s` };
}

export default function CreateNFTCollectionPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const subdomain = useSubdomain();
  const { address: sender } = useAccount();

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [maxSupply, setMaxSupply] = useState("100");
  const [mintPriceEth, setMintPriceEth] = useState("0.01");
  const [maxPerWallet, setMaxPerWallet] = useState("0");
  const [royaltyPct, setRoyaltyPct] = useState("5");
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [discord, setDiscord] = useState("");

  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [isPreparing, setIsPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [preparedCoverUrl, setPreparedCoverUrl] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launchedCollection, setLaunchedCollection] = useState<`0x${string}` | null>(null);

  const ethBalance = useBalance({ address: sender, chainId: chainConfig?.chainId, query: { enabled: Boolean(sender) } });

  const feeQuery = useReadContract({
    address: chainConfig?.nftFactoryAddress, abi: launchNFTFactoryAbi, functionName: "collectionCreationFee",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.nftFactoryAddress) },
  });
  const minBalanceQuery = useReadContract({
    address: chainConfig?.nftFactoryAddress, abi: launchNFTFactoryAbi, functionName: "minWalletBalance",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.nftFactoryAddress) },
  });
  const cooldownQuery = useReadContract({
    address: chainConfig?.nftFactoryAddress, abi: launchNFTFactoryAbi, functionName: "launchCooldown",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.nftFactoryAddress) },
  });
  const lastLaunchQuery = useReadContract({
    address: chainConfig?.nftFactoryAddress, abi: launchNFTFactoryAbi, functionName: "lastLaunchAt",
    args: sender ? [sender] : undefined,
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.nftFactoryAddress) && Boolean(sender) },
  });

  const creationFee = (feeQuery.data as bigint | undefined) ?? 0n;
  const minWalletBalance = (minBalanceQuery.data as bigint | undefined) ?? 0n;
  const cooldown = cooldownQuery.data as bigint | undefined;
  const lastLaunchAt = lastLaunchQuery.data as bigint | undefined;
  const { active: cooldownActive, label: cooldownLabel } = useCooldownLabel(lastLaunchAt, cooldown);

  const mintPriceWei = useMemo(() => {
    try { return mintPriceEth.trim() ? parseEther(mintPriceEth.trim()) : 0n; } catch { return 0n; }
  }, [mintPriceEth]);

  const maxSupplyNum = useMemo(() => Math.max(0, Math.floor(Number(maxSupply) || 0)), [maxSupply]);
  const maxPerWalletNum = useMemo(() => Math.max(0, Math.floor(Number(maxPerWallet) || 0)), [maxPerWallet]);
  const royaltyBps = useMemo(() => Math.max(0, Math.min(1000, Math.round((Number(royaltyPct) || 0) * 100))), [royaltyPct]);

  const nameValid = name.trim().length > 0;
  const symbolValid = symbol.trim().length > 0 && symbol.length <= 12;
  const supplyValid = maxSupplyNum > 0;
  const walletBalanceInsufficient = ethBalance.data ? ethBalance.data.value < minWalletBalance : false;
  const feeAffordable = ethBalance.data ? ethBalance.data.value >= creationFee : false;

  const canSubmit =
    Boolean(sender) && Boolean(chainConfig?.nftFactoryAddress) && nameValid && symbolValid && supplyValid &&
    !cooldownActive && !walletBalanceInsufficient && feeAffordable && !submittedHash && !isPreparing;

  const { writeContractAsync, isPending: isSubmitting } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: submittedHash, query: { enabled: Boolean(submittedHash) } });

  useEffect(() => {
    if (!receipt.data || !chainConfig) return;
    for (const log of receipt.data.logs) {
      try {
        const decoded = decodeEventLog({ abi: launchNFTFactoryAbi, data: log.data, topics: log.topics, eventName: "CollectionLaunched" });
        setLaunchedCollection(decoded.args.collection as `0x${string}`);
        return;
      } catch {}
    }
  }, [receipt.data, chainConfig]);

  useEffect(() => {
    if (!launchedCollection || !chainConfig) return;

    (async () => {
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chainConfig.slug).single();
      let bannerUrl: string | undefined;
      try { if (bannerFile) bannerUrl = await uploadTokenMedia(bannerFile, launchedCollection, "banner"); }
      catch (e) { console.error("Banner upload failed:", e); }

      if (chainRow) {
        try {
          await saveNftCollectionMetadata({
            chainId: chainRow.id,
            collectionAddress: launchedCollection,
            bannerUrl,
            websiteUrl: website,
            twitterUrl: twitter,
            discordUrl: discord,
          });
        } catch (err) {
          console.error("NFT collection metadata cache save failed:", err);
        }
      }
      window.location.href = nftCollectionHref(chainConfig.slug, launchedCollection, subdomain);
    })();
  }, [launchedCollection, chainConfig, subdomain]);

  async function handleCreate() {
    if (!chainConfig?.nftFactoryAddress || !sender) return;
    setLaunchError(null);
    setPrepError(null);

    let coverUrl = "";
    // Cover art must exist BEFORE the tx — it's part of the on-chain
    // CollectionInfo struct, same reasoning as the token launchpad's logo.
    if (coverFile) {
      setIsPreparing(true);
      try {
        const tempId = `pending-${sender.toLowerCase()}-${Date.now()}`;
        coverUrl = await uploadTokenMedia(coverFile, tempId, "logo");
        setPreparedCoverUrl(coverUrl);
      } catch {
        setIsPreparing(false);
        setPrepError("Cover image upload failed — please retry before creating.");
        return;
      }
      setIsPreparing(false);
    }

    // Field order MUST exactly match NFTLauncherTypes.CollectionInfo as
    // declared in LaunchNFT.sol.
    const info = {
      deployer: sender,
      baseURI: "",
      coverImage: coverUrl,
      description: description.trim(),
      royaltyBps: BigInt(royaltyBps),
    };

    try {
      const hash = await writeContractAsync({
        address: chainConfig.nftFactoryAddress,
        abi: launchNFTFactoryAbi,
        functionName: "createCollection",
        args: [name.trim(), symbol.trim(), BigInt(maxSupplyNum), mintPriceWei, BigInt(maxPerWalletNum), info],
        value: creationFee,
        chainId: chainConfig.chainId,
      });
      setSubmittedHash(hash);
    } catch (err: any) {
      setLaunchError(err?.shortMessage ?? "Transaction failed");
    }
  }

  if (!chainConfig) return null;

  if (!chainConfig.nftFactoryAddress) {
    return (
      <PageChrome>
        <Nav activeChainSlug={chainConfig.slug} />
        <main className="max-w-lg mx-auto px-4 pt-28 pb-16 text-center">
          <p className="text-muted text-sm">The NFT launchpad isn&rsquo;t deployed on {chainConfig.name} yet.</p>
        </main>
      </PageChrome>
    );
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Fixed-price mint</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Create a collection</h1>
          <p className="text-muted text-sm mt-2">
            Deploys your NFT collection with a fixed mint price and supply — buyers mint directly, resell on the
            marketplace after.
          </p>
        </div>

        {/* Admin-gated during development — remove once the NFT launchpad is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="The NFT launchpad is admin-only for now, while it's still in dev/test — sign to confirm access.">
        <Panel className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-muted block mb-1">Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Symbol</label>
              <input value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={12} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
            </div>
          </div>

          <ImagePicker label="Cover art (square)" file={coverFile} onChange={setCoverFile} aspect="w-24 h-24 rounded-lg mx-auto" aspectRatio={1} ratioLabel="1:1 (square)" />
          <ImagePicker label="Banner (wide, optional)" file={bannerFile} onChange={setBannerFile} aspect="w-full h-24 rounded-lg" aspectRatio={3} ratioLabel="3:1 (wide)" />

          <div>
            <label className="text-xs text-muted block mb-1">Description</label>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-muted block mb-1">Max supply</label>
              <input type="text" inputMode="numeric" value={maxSupply} onChange={(e) => setMaxSupply(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Mint price (ETH)</label>
              <input type="text" inputMode="decimal" value={mintPriceEth} onChange={(e) => setMintPriceEth(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Max per wallet (0 = unlimited)</label>
              <input type="text" inputMode="numeric" value={maxPerWallet} onChange={(e) => setMaxPerWallet(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Resale royalty % (max 10%)</label>
              <input type="text" inputMode="decimal" value={royaltyPct} onChange={(e) => setRoyaltyPct(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-muted block mb-1">Website</label>
              <input value={website} onChange={(e) => setWebsite(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">X (Twitter)</label>
              <input value={twitter} onChange={(e) => setTwitter(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
            </div>
          </div>

          <div className="border-t border-line pt-3 text-xs text-muted space-y-1">
            <div className="flex justify-between"><span>Collection creation fee</span><span className="font-mono">{formatEther(creationFee)} ETH</span></div>
            <div className="flex justify-between"><span>Your balance</span><span className="font-mono">{ethBalance.data ? formatEther(ethBalance.data.value) : "—"} ETH</span></div>
          </div>

          {walletBalanceInsufficient && <p className="text-xs text-red-400">Wallet balance below the minimum required to launch.</p>}
          {!feeAffordable && sender && <p className="text-xs text-red-400">Insufficient balance to cover the creation fee.</p>}
          {cooldownActive && <p className="text-xs text-amber-400">Cooldown active — try again in {cooldownLabel}.</p>}
          {prepError && <p className="text-xs text-red-400">{prepError}</p>}
          {launchError && <p className="text-xs text-red-400">{launchError}</p>}

          <Button onClick={handleCreate} disabled={!canSubmit || isSubmitting || receipt.isLoading}>
            {isPreparing ? "Uploading…" : isSubmitting || receipt.isLoading ? "Creating…" : "Create collection"}
          </Button>
        </Panel>
        </AdminGate>
      </main>
    </PageChrome>
  );
}
