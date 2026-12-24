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
import { useAccount, useBalance, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { getChainConfig } from "@/config/chains";
import { launchNFTFactoryAbi, MINT_MODES } from "@/config/abis";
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
import { ExtraSocialsEditor, cleanExtraSocials } from "@/components/ExtraSocialsEditor";
import { ArtworkGrid } from "@/components/nft/ArtworkGrid";
import { CollectionPreview } from "@/components/nft/CollectionPreview";
import { TraitsEditor } from "@/components/nft/TraitsEditor";
import { TraitDefinition } from "@/lib/traitAssignment";
import type { ExtraSocial } from "@/lib/socialPlatforms";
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
  // Same free-form socials the token create page offers — previously the
  // NFT form only had hardcoded website/twitter/discord slots.
  const [extraSocials, setExtraSocials] = useState<ExtraSocial[]>([]);

  // Per-token artwork. Until now baseURI was hardcoded to "" here, so
  // tokenURI came back as a bare "0.json" — a relative URI with no host —
  // and per-token art never resolved for ANY collection made in this form.
  // Two ways in: upload the images and we build + pin the metadata folder,
  // or paste a baseURI you already pinned yourself.
  // Three ways in: upload the images and we build + pin the metadata folder,
  // point at an images folder you already pinned (we still build the
  // metadata), or paste a finished metadata baseURI and we pin nothing.
  const [artMode, setArtMode] = useState<"upload" | "images-link" | "cid">("upload");
  const [artFiles, setArtFiles] = useState<File[]>([]);
  const [imagesLink, setImagesLink] = useState("");
  const [imagesExt, setImagesExt] = useState("png");
  const [manualBaseUri, setManualBaseUri] = useState("");
  const [uploadedBaseUri, setUploadedBaseUri] = useState<string | null>(null);

  // Optional: the creator's own per-token metadata (names, descriptions,
  // traits). Without it we generate "<Collection> #<id>" documents from the
  // fields above; with it, their values win and only `image` is rewritten to
  // whatever we actually pinned.
  const [metadataFiles, setMetadataFiles] = useState<File[]>([]);

  // Traits defined here in the form. The upload route draws one value per
  // trait for each token; an imported metadata file that already carries
  // attributes takes precedence over these.
  const [traits, setTraits] = useState<TraitDefinition[]>([]);

  // How token ids are handed out — see MINT_MODES / LaunchNFT.MintMode.
  const [mintMode, setMintMode] = useState<number>(0);
  const isPremint = mintMode === 2;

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

  const { writeContractAsync, isPending: isSubmitting } = useWriteContractOnChain();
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
            extraSocials: cleanExtraSocials(extraSocials),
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

    // Resolve the metadata directory BEFORE the tx — baseURI is part of the
    // on-chain CollectionInfo struct, same as the cover image above.
    let baseURI = "";
    if (artMode === "cid") {
      baseURI = manualBaseUri.trim();
    } else if (
      artFiles.length > 0 ||
      (artMode === "images-link" && imagesLink.trim()) ||
      metadataFiles.length > 0 ||
      traits.some((t) => t.name.trim() && t.values.some((v) => v.value.trim()))
    ) {
      // Reuse a previous successful upload rather than re-pinning (and
      // re-paying for) the same files if an earlier attempt failed at the
      // transaction step rather than the upload step.
      if (uploadedBaseUri) {
        baseURI = uploadedBaseUri;
      } else {
        setIsPreparing(true);
        try {
          const fd = new FormData();
          if (artMode === "upload") for (const f of artFiles) fd.append("files", f);
          for (const f of metadataFiles) fd.append("metadata", f);
          const usableTraits = traits.filter((t) => t.name.trim() && t.values.some((v) => v.value.trim()));
          if (usableTraits.length > 0) fd.append("traits", JSON.stringify(usableTraits));
          if (artMode === "images-link") {
            fd.append("imagesBaseUri", imagesLink.trim());
            fd.append("imagesExt", imagesExt.trim());
            // With no files and no metadata to count, the supply is the only
            // thing that says how many <id>.json documents to generate.
            fd.append("count", String(maxSupplyNum));
          }
          fd.append("name", name.trim());
          fd.append("description", description.trim());
          const res = await fetch("/api/nft/upload-collection", { method: "POST", body: fd });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? "Artwork upload failed");
          baseURI = data.baseURI as string;
          setUploadedBaseUri(baseURI);
        } catch (e: any) {
          setIsPreparing(false);
          setPrepError(e?.message ?? "Artwork upload failed — please retry before creating.");
          return;
        }
        setIsPreparing(false);
      }
    }

    // Field order MUST exactly match NFTLauncherTypes.CollectionInfo as
    // declared in LaunchNFT.sol.
    const info = {
      deployer: sender,
      baseURI,
      coverImage: coverUrl,
      description: description.trim(),
      royaltyBps: BigInt(royaltyBps),
    };

    try {
      const hash = await writeContractAsync({
        address: chainConfig.nftFactoryAddress,
        abi: launchNFTFactoryAbi,
        functionName: "createCollection",
        args: [name.trim(), symbol.trim(), BigInt(maxSupplyNum), isPremint ? 0n : mintPriceWei, isPremint ? 0n : BigInt(maxPerWalletNum), info, mintMode],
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
      <main className="max-w-5xl mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Fixed-price mint</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Create a collection</h1>
          <p className="text-muted text-sm mt-2">
            Deploys your NFT collection with a fixed mint price and supply — buyers mint directly, resell on the
            marketplace after.
          </p>
        </div>

        {/* Admin-gated during development — remove once the NFT launchpad is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="The NFT launchpad is admin-only for now, while it's still in dev/test — sign to confirm access.">
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_20rem] gap-5 items-start">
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

          {/* Per-token artwork — distinct from the cover/banner above, which
              are collection branding. This is what each individual NFT
              actually looks like. */}
          <div className="border-t border-line pt-4 space-y-3">
            <div>
              <label className="text-sm text-muted block mb-1">NFT artwork</label>
              <p className="text-xs text-muted">
                The image for each individual NFT — separate from the cover art above. Upload them in mint order:
                the first image becomes #0, the second #1, and so on.
              </p>
            </div>

            <div className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={() => setArtMode("upload")}
                className={`px-2.5 py-1 rounded-full border ${artMode === "upload" ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted"}`}
              >
                Upload images
              </button>
              <button
                type="button"
                onClick={() => setArtMode("images-link")}
                className={`px-2.5 py-1 rounded-full border ${artMode === "images-link" ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted"}`}
              >
                Link to images
              </button>
              <button
                type="button"
                onClick={() => setArtMode("cid")}
                className={`px-2.5 py-1 rounded-full border ${artMode === "cid" ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted"}`}
              >
                I already have a CID
              </button>
            </div>

            {artMode === "upload" ? (
              <>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  onChange={(e) => {
                    setArtFiles(Array.from(e.target.files ?? []));
                    // Any change to the file set invalidates a previous pin.
                    setUploadedBaseUri(null);
                  }}
                  className="w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-full file:border file:border-line file:bg-transparent file:text-cream file:text-xs"
                />
                <ArtworkGrid
                  files={artFiles}
                  maxSupply={maxSupplyNum}
                  onRemove={(i) => {
                    setArtFiles((prev) => prev.filter((_, idx) => idx !== i));
                    // Removing an image changes the mint order, so any
                    // previous pin no longer describes this set.
                    setUploadedBaseUri(null);
                  }}
                />
                {artFiles.length > 0 && uploadedBaseUri && (
                  <p className="text-xs text-green-lite">Uploaded &amp; pinned ✓</p>
                )}
                <p className="text-[11px] text-muted">
                  We pin the images and generate the matching metadata for you. Up to 200 images here — for a bigger
                  set, pin the folder yourself and use the CID option.
                </p>
              </>
            ) : artMode === "images-link" ? (
              <>
                <div className="flex gap-2">
                  <input
                    value={imagesLink}
                    onChange={(e) => { setImagesLink(e.target.value); setUploadedBaseUri(null); }}
                    placeholder="ipfs://<images cid>/"
                    className="flex-1 min-w-0 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                  />
                  <select
                    value={imagesExt}
                    onChange={(e) => { setImagesExt(e.target.value); setUploadedBaseUri(null); }}
                    className="bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                  >
                    {["png", "jpg", "jpeg", "webp", "gif"].map((ext) => (
                      <option key={ext} value={ext} className="bg-black">.{ext}</option>
                    ))}
                  </select>
                </div>
                <p className="text-[11px] text-muted">
                  Your images stay where they are — we only build and pin the metadata folder that points at them, so
                  each NFT gets <span className="font-mono">{"<link>/<id>."}{imagesExt}</span>. The folder must hold{" "}
                  <span className="font-mono">0.{imagesExt}</span>, <span className="font-mono">1.{imagesExt}</span>… up
                  to <span className="font-mono">{Math.max(0, maxSupplyNum - 1)}.{imagesExt}</span>.
                </p>
              </>
            ) : (
              <>
                <input
                  value={manualBaseUri}
                  onChange={(e) => setManualBaseUri(e.target.value)}
                  placeholder="ipfs://<cid>/"
                  className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                />
                <p className="text-[11px] text-muted">
                  Must be a folder containing <span className="font-mono">0.json</span>,{" "}
                  <span className="font-mono">1.json</span>… — each with its own <span className="font-mono">image</span>{" "}
                  field. Include the trailing slash.
                </p>
              </>
            )}
            <p className="text-[11px] text-muted">
              Not sure yet? You can leave this empty and set it later from the collection page — useful for a delayed
              reveal, and the only way to fix a wrong CID.
            </p>

            {/* Metadata import — only meaningful when we're the ones building
                the metadata folder; the CID path already has finished JSON. */}
            {artMode !== "cid" && (
              <div className="border-t border-line/60 pt-3 space-y-2">
                <label className="text-xs text-muted block">Metadata JSON (optional)</label>
                <input
                  type="file"
                  accept="application/json,.json"
                  multiple
                  onChange={(e) => {
                    setMetadataFiles(Array.from(e.target.files ?? []));
                    setUploadedBaseUri(null);
                  }}
                  className="w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-full file:border file:border-line file:bg-transparent file:text-cream file:text-xs"
                />
                {metadataFiles.length > 0 && (
                  <p className="text-xs text-muted">
                    <span className="text-cream">{metadataFiles.length}</span> file
                    {metadataFiles.length === 1 ? "" : "s"} selected
                    {artMode === "upload" && artFiles.length > 0 && metadataFiles.length > 1 && metadataFiles.length !== artFiles.length && (
                      <span className="text-amber-400"> — must match your {artFiles.length} images one-to-one</span>
                    )}
                  </p>
                )}
                <p className="text-[11px] text-muted">
                  Either one file holding an array in mint order, or one{" "}
                  <span className="font-mono">0.json</span>, <span className="font-mono">1.json</span>… per token.
                  Names, descriptions and <span className="font-mono">attributes</span> (traits) are kept; each{" "}
                  <span className="font-mono">image</span> is rewritten to the artwork above. Leave empty and we
                  generate plain <span className="font-mono">{name.trim() || "Collection"} #0</span>-style metadata.
                </p>
              </div>
            )}

            {/* Traits defined in the form rather than imported. Hidden on the
                paste-a-CID path, where the metadata is already finished and
                nothing here would be applied. */}
            {artMode !== "cid" && (
              <TraitsEditor traits={traits} onChange={setTraits} supply={maxSupplyNum} />
            )}
          </div>

          <div>
            <label className="text-xs text-muted block mb-1">Description</label>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
          </div>

          {/* Mint method — changes what the buyer flow even is, so it sits
              above the price fields it can make irrelevant. */}
          <div className="border-t border-line pt-4 space-y-2">
            <label className="text-sm text-muted block">Mint method</label>
            <div className="space-y-2">
              {MINT_MODES.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => setMintMode(m.value)}
                  className={`w-full text-left rounded border px-3 py-2 ${mintMode === m.value ? "border-silver bg-white/[0.06]" : "border-line"}`}
                >
                  <div className={`text-sm font-semibold ${mintMode === m.value ? "text-ignite" : "text-cream"}`}>{m.label}</div>
                  <div className="text-[11px] text-muted mt-0.5">{m.blurb}</div>
                </button>
              ))}
            </div>
            {isPremint && (
              <p className="text-[11px] text-amber-400">
                After creating, mint the supply to yourself from the collection page (in batches for a large supply),
                then list what you want to sell on the marketplace. Mint price and per-wallet cap don&rsquo;t apply.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-muted block mb-1">Max supply</label>
              <input type="text" inputMode="numeric" value={maxSupply} onChange={(e) => setMaxSupply(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Mint price (ETH)</label>
              <input type="text" inputMode="decimal" value={isPremint ? "" : mintPriceEth} disabled={isPremint} placeholder={isPremint ? "n/a — no public mint" : undefined} onChange={(e) => setMintPriceEth(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono disabled:opacity-40" />
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Max per wallet (0 = unlimited)</label>
              <input type="text" inputMode="numeric" value={isPremint ? "" : maxPerWallet} disabled={isPremint} placeholder={isPremint ? "n/a — no public mint" : undefined} onChange={(e) => setMaxPerWallet(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono disabled:opacity-40" />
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

          <ExtraSocialsEditor rows={extraSocials} onChange={setExtraSocials} />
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

        {/* Sticky so it stays visible while the form is filled in — the point
            is to see the effect of a field as you change it, not after a
            scroll back up. */}
        <div className="lg:sticky lg:top-24">
          <CollectionPreview
            name={name}
            symbol={symbol}
            coverFile={coverFile}
            bannerFile={bannerFile}
            firstArtFile={artFiles[0] ?? null}
            maxSupply={maxSupplyNum}
            mintPriceEth={mintPriceEth}
            mintMode={mintMode}
            traits={traits}
            nativeLabel={chainConfig.nativeCurrencyLabel}
          />
        </div>
        </div>
        </AdminGate>
      </main>
    </PageChrome>
  );
}
