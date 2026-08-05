"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { formatEther, parseEther, decodeEventLog } from "viem";
import { useAccount, useBalance, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { launchFactoryAbi } from "@/config/abis";
import { previewTokensOut, PROJECT_SUPPLY } from "@/lib/launchConstants";
import { formatNumber } from "@/lib/format";
import { uploadTokenMedia, saveLaunchMetadata } from "@/lib/api";
import { SOCIAL_PLATFORMS, ExtraSocial, SocialPlatformId, CUSTOM_SOCIAL_PLATFORM } from "@/lib/socialPlatforms";
import { CUSTOM_SOCIAL_ICON_IDS, CustomSocialIcon, type CustomSocialIconId } from "@/components/icons/CustomSocialIcons";
import { supabase } from "@/lib/supabase";
import { useSubdomain } from "@/lib/subdomain-context";
import { tokenHref } from "@/lib/routes";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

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

async function getImageDimensions(file: File): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = objectUrl;
    });
    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// 2% tolerance — enough to absorb a pixel or two of rounding from whatever
// tool exported the image, not enough to let an actually-mismatched crop
// (e.g. 4:3 passed off as 3:1) through.
const ASPECT_RATIO_TOLERANCE = 0.02;

function matchesAspectRatio(width: number, height: number, aspectRatio: number): boolean {
  return Math.abs(width / height - aspectRatio) / aspectRatio <= ASPECT_RATIO_TOLERANCE;
}

function ImagePicker({
  label,
  file,
  onChange,
  aspect,
  aspectRatio,
  ratioLabel,
}: {
  label: string;
  file: File | null;
  onChange: (f: File | null) => void;
  aspect: string;
  aspectRatio: number;
  ratioLabel: string;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Create the blob URL once per file change (not on every re-render, which
  // happens every second from the cooldown timer) — otherwise the <img> src
  // keeps getting swapped out before the browser finishes loading it.
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Images are rejected outright rather than auto-cropped — a silent crop
  // can cut off part of the artwork the user didn't intend to lose, so the
  // ratio requirement is enforced strictly and the user re-exports/crops
  // it themselves instead.
  const handleFile = async (f: File | null) => {
    if (!f) { onChange(null); setError(null); return; }
    try {
      const { width, height } = await getImageDimensions(f);
      if (!matchesAspectRatio(width, height, aspectRatio)) {
        setError(`Must be ${ratioLabel} — this image is ${width}×${height}. Crop it to that ratio and re-upload.`);
        onChange(null);
        return;
      }
      setError(null);
      onChange(f);
    } catch {
      setError("Couldn't read this image — try a different file.");
      onChange(null);
    }
  };

  return (
    <div>
      <label className="text-sm text-muted block mb-1">{label}</label>
      <p className="text-[11px] text-muted mb-1">Must be exactly {ratioLabel}.</p>
      <label
        className={`block ${aspect} border border-dashed border-line rounded-lg cursor-pointer bg-bg-2 overflow-hidden flex items-center justify-center hover:border-green transition-colors`}
      >
        {preview ? (
          <img src={preview} className="w-full h-full object-cover" alt={label} />
        ) : (
          <span className="text-muted text-xs">Click to upload</span>
        )}
        <input
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
        />
      </label>
      {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
    </div>
  );
}

export default function CreateTokenPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const subdomain = useSubdomain();
  const { address: sender } = useAccount();

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [discord, setDiscord] = useState("");
  const [extraSocials, setExtraSocials] = useState<ExtraSocial[]>([]);

  const addExtraSocial = () =>
    setExtraSocials((rows) => [...rows, { platform: SOCIAL_PLATFORMS[0].id, url: "" }]);
  const removeExtraSocial = (index: number) =>
    setExtraSocials((rows) => rows.filter((_, i) => i !== index));
  const updateExtraSocial = (index: number, patch: Partial<ExtraSocial>) =>
    setExtraSocials((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const [firstBuyEth, setFirstBuyEth] = useState("");
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [metaStatus, setMetaStatus] = useState<"idle" | "saving" | "done" | "failed">("idle");

  // NEW: pre-tx upload state
  const [isPreparing, setIsPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const ethBalance = useBalance({ address: sender, chainId: chainConfig?.chainId, query: { enabled: Boolean(sender) } });

  const launchFeeQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "launchFee",
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig) },
  });
  const minBalanceQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "minWalletBalance",
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig) },
  });
  const cooldownQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "launchCooldown",
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig) },
  });
  const lastLaunchQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "lastLaunchAt",
    args: sender ? [sender] : undefined,
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig) && Boolean(sender) },
  });

  const launchFee = (launchFeeQuery.data as bigint | undefined) ?? 0n;
  const minWalletBalance = (minBalanceQuery.data as bigint | undefined) ?? 0n;
  const cooldown = cooldownQuery.data as bigint | undefined;
  const lastLaunchAt = lastLaunchQuery.data as bigint | undefined;
  const { active: cooldownActive, label: cooldownLabel } = useCooldownLabel(lastLaunchAt, cooldown);

  const firstBuyWei = useMemo(() => {
    if (!firstBuyEth.trim()) return 0n;
    try {
      return parseEther(firstBuyEth.trim());
    } catch {
      return 0n;
    }
  }, [firstBuyEth]);

  const totalRequired = launchFee + firstBuyWei;

  // The two tick ranges (TICK_*_BELOW vs TICK_*_ABOVE) are exact mirrors of
  // each other by design, so the token amount out is identical regardless of
  // which one ends up token0 vs token1 on-chain — which isn't knowable yet
  // anyway, since the token doesn't exist until this same transaction
  // deploys it. Passing either value here is safe.
  const predictedTokensOut = useMemo(
    () => previewTokensOut(Number(firstBuyEth) || 0, true),
    [firstBuyEth]
  );

  const nameValid = name.trim().length > 0;
  const symbolValid = symbol.trim().length > 0 && symbol.length <= 12;
  const walletBalanceInsufficient = ethBalance.data ? ethBalance.data.value < minWalletBalance : false;
  const feeAffordable = ethBalance.data ? ethBalance.data.value >= totalRequired : false;

  const canSubmit =
    Boolean(sender) && nameValid && symbolValid && !cooldownActive &&
    !walletBalanceInsufficient && feeAffordable && !submittedHash && !isPreparing;

  const { writeContractAsync, isPending: isSubmitting } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: submittedHash, query: { enabled: Boolean(submittedHash) } });

  const [launchedToken, setLaunchedToken] = useState<`0x${string}` | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  useEffect(() => {
    if (!receipt.data || !chainConfig) return;
    for (const log of receipt.data.logs) {
      try {
        const decoded = decodeEventLog({ abi: launchFactoryAbi, data: log.data, topics: log.topics, eventName: "TokenLaunched" });
        setLaunchedToken(decoded.args.token as `0x${string}`);
        return;
      } catch {}
    }
  }, [receipt.data, chainConfig]);

  // Banner + Supabase cache write happens AFTER deploy (banner isn't on-chain).
  useEffect(() => {
    if (!launchedToken || !chainConfig) return;

    (async () => {
      setMetaStatus("saving");
      const { data: chainRow, error: chainRowError } = await supabase
        .from("chains").select("id").eq("slug", chainConfig.slug).single();
      if (chainRowError || !chainRow) {
        setMetaStatus("failed");
        // Token pages only ever live on the root domain, never on a feature
        // subdomain like create.hoodxchange.com — router.push can't cross
        // origins, so use a real navigation via the subdomain-aware helper.
        window.location.href = tokenHref(chainConfig.slug, launchedToken, subdomain);
        return;
      }

      let bannerUrl: string | undefined;
      try { if (bannerFile) bannerUrl = await uploadTokenMedia(bannerFile, launchedToken, "banner"); }
      catch (e) { console.error("Banner upload failed:", e); }

      try {
        // logo/description/socials are already on-chain now; this call is just an
        // optimistic cache write so the UI has data before the indexer catches up.
        await saveLaunchMetadata({
          chainId: chainRow.id,
          tokenAddress: launchedToken,
          description,
          logoUrl: preparedLogoUrl ?? undefined,
          bannerUrl,
          websiteUrl: website,
          twitterUrl: twitter,
          telegramUrl: telegram,
          discordUrl: discord,
          extraSocials: extraSocials
            .map((r) => ({ ...r, url: r.url.trim(), label: r.label?.trim() }))
            .filter((r) => r.url.length > 0 && (r.platform !== CUSTOM_SOCIAL_PLATFORM || !!r.label)),
        });
        setMetaStatus("done");
      } catch (err) {
        console.error("Metadata cache save failed:", err);
        setMetaStatus("failed");
      }
      window.location.href = tokenHref(chainConfig.slug, launchedToken, subdomain);
    })();
  }, [launchedToken, chainConfig, subdomain]);

  // Holds the logo URL once uploaded, pre-transaction.
  const [preparedLogoUrl, setPreparedLogoUrl] = useState<string | null>(null);

  async function handleCreate() {
    if (!chainConfig || !sender) return;
    setLaunchError(null);
    setPrepError(null);

    let logoUrl = "";

    // Logo must exist BEFORE the tx because it's part of the on-chain TokenInfo struct.
    if (logoFile) {
      setIsPreparing(true);
      try {
        const tempId = `pending-${sender.toLowerCase()}-${Date.now()}`;
        logoUrl = await uploadTokenMedia(logoFile, tempId, "logo");
        setPreparedLogoUrl(logoUrl);
      } catch (err: any) {
        setIsPreparing(false);
        setPrepError("Logo upload failed — please retry before launching.");
        return;
      }
      setIsPreparing(false);
    }

    // NOTE: field order here MUST exactly match LauncherTypes.TokenInfo / Socials
    // as declared in LaunchToken.sol. Verify before relying on this.
    const info = {
      deployer: sender,
      logo: logoUrl,
      description: description.trim(),
      socials: {
        telegram: telegram.trim(),
        twitter: twitter.trim(),
        discord: discord.trim(),
        website: website.trim(),
        farcaster: "",
      },
    };

    try {
      const hash = await writeContractAsync({
        address: chainConfig.factoryAddress,
        abi: launchFactoryAbi,
        functionName: "createToken",
        // No slippage protection needed on the first buy: it trades against
        // the pool this same transaction just seeded, so there's no existing
        // price for anyone to have sandwiched.
        args: [name.trim(), symbol.trim(), firstBuyWei, 0n, info],
        value: totalRequired,
        chainId: chainConfig.chainId,
      });
      setSubmittedHash(hash);
    } catch (err: any) {
      setLaunchError(err?.shortMessage ?? "Transaction failed");
    }
  }

  if (!chainConfig) return null;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Gas-only · fair launch · LP locked</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Launch a token</h1>
          <p className="text-muted text-sm mt-2">
            Deploys your token, seeds Uniswap V3 liquidity, and locks it permanently — all in one transaction.
          </p>
        </div>

        <Panel>
          <div className="space-y-4">
            <ImagePicker label="Logo (square)" file={logoFile} onChange={setLogoFile} aspect="w-24 h-24 rounded-full" aspectRatio={1} ratioLabel="1:1 (square)" />
            <ImagePicker label="Banner (wide)" file={bannerFile} onChange={setBannerFile} aspect="w-full h-32 rounded-lg" aspectRatio={3} ratioLabel="3:1 (wide)" />

            <div>
              <label className="text-sm text-muted block mb-1">Token name</label>
              <input
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors"
                placeholder="e.g. Hood X"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={Boolean(submittedHash)}
              />
            </div>

            <div>
              <label className="text-sm text-muted block mb-1">Ticker (max 12 characters)</label>
              <input
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors font-mono uppercase"
                placeholder="e.g. $HOODX"
                value={symbol}
                maxLength={12}
                onChange={(e) => setSymbol(e.target.value)}
                disabled={Boolean(submittedHash)}
              />
            </div>

            <div>
              <label className="text-sm text-muted block mb-1">Description</label>
              <textarea
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors min-h-[80px]"
                placeholder="What's this token about?"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors" placeholder="Website" value={website} onChange={(e) => setWebsite(e.target.value)} />
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors" placeholder="Twitter/X" value={twitter} onChange={(e) => setTwitter(e.target.value)} />
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors" placeholder="Telegram" value={telegram} onChange={(e) => setTelegram(e.target.value)} />
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors" placeholder="Discord" value={discord} onChange={(e) => setDiscord(e.target.value)} />
            </div>

            <div>
              <label className="text-sm text-muted block mb-2">More socials (optional)</label>
              {extraSocials.length > 0 && (
                <div className="space-y-2 mb-2">
                  {extraSocials.map((row, i) => {
                    const isCustom = row.platform === CUSTOM_SOCIAL_PLATFORM;
                    return (
                      <div key={i} className="space-y-1.5 border border-line/60 rounded-lg p-2">
                        <div className="flex gap-2">
                          <select
                            className="bg-transparent border border-line rounded-lg px-2 py-2 text-sm outline-none focus:border-green transition-colors shrink-0 [&>option]:bg-panel [&>option]:text-cream"
                            value={row.platform}
                            onChange={(e) => {
                              const value = e.target.value;
                              if (value === CUSTOM_SOCIAL_PLATFORM) {
                                updateExtraSocial(i, { platform: CUSTOM_SOCIAL_PLATFORM, label: "", icon: CUSTOM_SOCIAL_ICON_IDS[0] });
                              } else {
                                updateExtraSocial(i, { platform: value as SocialPlatformId, label: undefined, icon: undefined });
                              }
                            }}
                          >
                            {SOCIAL_PLATFORMS.map((p) => (
                              <option key={p.id} value={p.id} className="bg-panel text-cream">
                                {p.label}
                              </option>
                            ))}
                            <option value={CUSTOM_SOCIAL_PLATFORM} className="bg-panel text-cream">
                              Custom…
                            </option>
                          </select>
                          {isCustom && (
                            <input
                              className="w-28 shrink-0 bg-transparent border border-line rounded-lg px-2 py-2 text-sm outline-none focus:border-green transition-colors"
                              placeholder="Label"
                              maxLength={30}
                              value={row.label ?? ""}
                              onChange={(e) => updateExtraSocial(i, { label: e.target.value })}
                            />
                          )}
                          <input
                            className="flex-1 min-w-0 bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors"
                            placeholder="https://…"
                            value={row.url}
                            onChange={(e) => updateExtraSocial(i, { url: e.target.value })}
                          />
                          <button
                            type="button"
                            onClick={() => removeExtraSocial(i)}
                            className="shrink-0 px-3 rounded-lg border border-line text-muted hover:text-down hover:border-down/50 transition-colors"
                            aria-label="Remove link"
                          >
                            ×
                          </button>
                        </div>
                        {isCustom && (
                          <div className="flex items-center gap-1.5 flex-wrap pl-0.5">
                            <span className="text-[10px] text-muted uppercase tracking-wide mr-1">Icon</span>
                            {CUSTOM_SOCIAL_ICON_IDS.map((iconId) => (
                              <button
                                key={iconId}
                                type="button"
                                onClick={() => updateExtraSocial(i, { icon: iconId })}
                                className={`w-7 h-7 rounded-md border flex items-center justify-center transition-colors ${
                                  row.icon === iconId ? "border-green text-green bg-green/10" : "border-line text-muted hover:text-cream hover:border-cream/40"
                                }`}
                                aria-label={`Use ${iconId} icon`}
                              >
                                <CustomSocialIcon id={iconId as CustomSocialIconId} size={13} />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              <button
                type="button"
                onClick={addExtraSocial}
                className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-1.5 text-muted hover:text-green hover:border-green transition-colors"
              >
                ＋ Add a link
              </button>
            </div>

            <div>
              <label className="text-sm text-muted block mb-1">
                First buy (optional) — buy your own token the instant it launches
              </label>
              <input
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-green transition-colors font-mono"
                placeholder="0.0"
                value={firstBuyEth}
                onChange={(e) => setFirstBuyEth(e.target.value)}
                disabled={Boolean(submittedHash)}
              />
              {predictedTokensOut > 0 && (
                <p className="text-xs text-green mt-1">
                  ≈ {formatNumber(predictedTokensOut, 0)} tokens ({formatNumber((predictedTokensOut / PROJECT_SUPPLY) * 100, 2)}% of supply)
                </p>
              )}
            </div>

            <div className="border-t border-line pt-3 space-y-1 text-sm">
              <div className="flex justify-between"><span className="text-muted">Launch fee</span><span className="font-mono text-cream">{formatEther(launchFee)} {chainConfig.nativeCurrencyLabel}</span></div>
              <div className="flex justify-between"><span className="text-muted">First buy</span><span className="font-mono text-cream">{formatEther(firstBuyWei)} {chainConfig.nativeCurrencyLabel}</span></div>
              {predictedTokensOut > 0 && (
                <div className="flex justify-between"><span className="text-muted">Tokens received</span><span className="font-mono text-green-lite">≈ {formatNumber(predictedTokensOut, 0)}</span></div>
              )}
              <div className="flex justify-between"><span className="text-muted">Total required</span><span className="font-mono text-gold-lite">{formatEther(totalRequired)} {chainConfig.nativeCurrencyLabel}</span></div>
              <div className="flex justify-between"><span className="text-muted">Min wallet balance</span><span className="font-mono text-cream">{formatEther(minWalletBalance)} {chainConfig.nativeCurrencyLabel}</span></div>
              <div className="flex justify-between"><span className="text-muted">Your balance</span><span className="font-mono text-cream">{ethBalance.data ? formatEther(ethBalance.data.value) : "—"} {chainConfig.nativeCurrencyLabel}</span></div>
            </div>

            {walletBalanceInsufficient && <p className="text-red-400 text-sm">Balance below minimum required to launch.</p>}
            {!walletBalanceInsufficient && !feeAffordable && <p className="text-red-400 text-sm">Insufficient balance for launch fee + first buy.</p>}
            {cooldownActive && <p className="text-gold-lite text-sm">Cooldown active — {cooldownLabel} remaining.</p>}
            {prepError && <p className="text-red-400 text-sm">{prepError}</p>}
            {launchError && <p className="text-red-400 text-sm">{launchError}</p>}

            {!submittedHash ? (
              <Button onClick={handleCreate} disabled={!canSubmit || isSubmitting}>
                {isPreparing ? "Uploading logo…" : isSubmitting ? "Confirm in wallet…" : "Launch token"}
              </Button>
            ) : (
              <div className="text-sm space-y-1">
                <p className="text-muted">
                  {receipt.isLoading && "Waiting for confirmation…"}
                  {receipt.isSuccess && !launchedToken && "Confirmed — reading launch event…"}
                  {launchedToken && metaStatus === "saving" && "Uploading banner & caching metadata…"}
                  {launchedToken && metaStatus !== "saving" && "Launched! Redirecting…"}
                </p>
                <a href={`${chainConfig.explorerUrl}/tx/${submittedHash}`} target="_blank" rel="noreferrer" className="underline text-green text-xs">
                  View transaction
                </a>
              </div>
            )}
          </div>
        </Panel>
      </main>
    </PageChrome>
  );
}
