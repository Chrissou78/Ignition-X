"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { parseEther, decodeEventLog } from "viem";
import { useAccount, useBalance, useReadContract, useSignMessage, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { getChainConfig } from "@/config/chains";
import { getV2Chain } from "@/config/v2";
import { launchFactoryAbi } from "@/config/abis";
import { previewTokensOut, PROJECT_SUPPLY } from "@/lib/launchConstants";
import { formatNumber } from "@/lib/format";
import { uploadTokenMedia } from "@/lib/api";
import { hasOffchainExtras, saveSignedLaunchMetadata, syncLaunchMetadata, type LaunchMetadataSnapshot } from "@/lib/launchMetadata";
import { SOCIAL_PLATFORMS, ExtraSocial } from "@/lib/socialPlatforms";
import { useSubdomain } from "@/lib/subdomain-context";
import { tokenHref } from "@/lib/routes";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ImagePicker } from "@/components/ImagePicker";
import { ExtraSocialsEditor } from "@/components/ExtraSocialsEditor";
import { FormSection, STILL_PANEL } from "@/components/create/FormSection";
import { MainSocialFields } from "@/components/create/MainSocialFields";
import { FeeModeChoice } from "@/components/create/FeeModeChoice";
import { TokenPreviewCard } from "@/components/create/TokenPreviewCard";
import { LaunchSummary } from "@/components/create/LaunchSummary";
import { LaunchedModal } from "@/components/create/LaunchedModal";
import { V2CreateForm } from "@/components/v2/V2CreateForm";
import { normalizeUrl } from "@/lib/url-safety";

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

// V2 replaces the page only on a chain where it is enabled (getV2Chain is undefined unless
// NEXT_PUBLIC_V2_ENABLED is exactly "true"); everywhere else the V1 page below is rendered unchanged.
export default function CreateTokenPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const v2 = chainConfig ? getV2Chain(chainConfig.chainId) : undefined;
  return chainConfig && v2 ? <V2CreateForm chainConfig={chainConfig} v2={v2} /> : <V1CreateTokenPage />;
}

function V1CreateTokenPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const subdomain = useSubdomain();
  const { address: sender } = useAccount();
  const { signMessageAsync } = useSignMessage();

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
  // Where this launch's LP fees go, fixed at creation. false = a StakingPool
  // (burn + staker rewards), true = a CreatorFeeVault the creator claims from.
  // Defaults to staking: it is the existing behaviour and the one that gives
  // holders something, so choosing to take the fees yourself should be a
  // deliberate act rather than what happens if you scroll past.
  const [creatorFees, setCreatorFees] = useState(false);
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [metaStatus, setMetaStatus] = useState<"idle" | "saving" | "done" | "failed">("idle");
  // What the form held when the launch was sent, for the banner and extra links the pop-up's button saves. The
  // pop-up shows as soon as the token is known and opens the token page; token pages only live on the root domain,
  // never on a feature subdomain like create.ignition-x.com, so it navigates via the subdomain-aware tokenHref.
  const [snapshot, setSnapshot] = useState<LaunchMetadataSnapshot | null>(null);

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

  const { writeContractAsync, isPending: isSubmitting } = useWriteContractOnChain();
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

  // The metadata write happens AFTER deploy (it needs the token address); the banner was uploaded before the
  // launch, in handleCreate. The browser no longer inserts launch_metadata (anyone could have inserted first with a
  // phishing link): the server copies the on-chain TokenInfo into it. That runs here in the background, without a
  // signature, while the launched pop-up is already open; a banner or extra links are saved by the pop-up's button
  // (one signature, from a click). If the creator leaves first, the token page finishes the sync.
  useEffect(() => {
    if (!launchedToken || !chainConfig) return;
    let cancelled = false;
    setMetaStatus("saving");
    syncLaunchMetadata(chainConfig.chainId, launchedToken).then((ok) => {
      if (!cancelled) setMetaStatus(ok ? "done" : "failed");
    });
    return () => { cancelled = true; };
  }, [launchedToken, chainConfig]);

  async function handleCreate() {
    if (!chainConfig || !sender) return;
    setLaunchError(null);
    setPrepError(null);

    let logoUrl = "";
    let bannerUrl = "";

    // Both images are uploaded BEFORE the tx: the logo is part of the on-chain TokenInfo struct, and a banner
    // that fails must stop the launch here, while the user can retry, not leave a live token without it.
    if (logoFile || bannerFile) {
      setIsPreparing(true);
      const tempId = `pending-${sender.toLowerCase()}-${Date.now()}`;
      try {
        if (logoFile) {
          try {
            logoUrl = await uploadTokenMedia(logoFile, tempId, "logo");
          } catch (err: any) {
            setPrepError(`Logo upload failed (${err?.message ?? "upload failed"}). Nothing was launched; please retry.`);
            return;
          }
        }
        if (bannerFile) {
          try {
            bannerUrl = await uploadTokenMedia(bannerFile, tempId, "banner");
          } catch (err: any) {
            setPrepError(`Banner upload failed (${err?.message ?? "upload failed"}). Nothing was launched; retry, or remove the banner to launch without one.`);
            return;
          }
        }
      } finally {
        setIsPreparing(false);
      }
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
        website: normalizeUrl(website),
        farcaster: "",
      },
    };

    setSnapshot({
      description,
      logoUrl: logoUrl || undefined,
      bannerUrl: bannerUrl || undefined,
      website, twitter, telegram, discord, extraSocials,
    });

    try {
      const hash = await writeContractAsync({
        address: chainConfig.factoryAddress,
        abi: launchFactoryAbi,
        functionName: "createToken",
        // No slippage protection needed on the first buy: it trades against
        // the pool this same transaction just seeded, so there's no existing
        // price for anyone to have sandwiched.
        args: [name.trim(), symbol.trim(), firstBuyWei, 0n, info, creatorFees],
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
      <main className="max-w-6xl mx-auto px-4 pt-28 pb-16">
        <div className="text-center mb-8">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Gas-only · fair launch · LP locked</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Launch a token</h1>
          <p className="text-muted text-sm mt-2">
            Deploys your token, seeds Uniswap V3 liquidity, and locks it permanently — all in one transaction.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] gap-6 items-start">
          <div className="space-y-6 min-w-0">
            <FormSection n={1} title="Identity" hint="What your token is called and what it's about.">
              {/* Logo beside the name and ticker: the three things a token is
                  recognised by, read together the way its card shows them. */}
              <div className="flex flex-col sm:flex-row gap-5">
                <div className="shrink-0">
                  <ImagePicker label="Logo (square)" file={logoFile} onChange={setLogoFile} aspect="w-24 h-24 rounded-full" aspectRatio={1} ratioLabel="1:1 (square)" />
                </div>
                <div className="flex-1 min-w-0 space-y-4">
                  <div>
                    <label className="text-sm text-muted block mb-1">Token name</label>
                    <input
                      className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors"
                      placeholder="e.g. Ignition X"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={Boolean(submittedHash)}
                    />
                  </div>

                  <div>
                    <label className="text-sm text-muted block mb-1">Ticker (max 12 characters)</label>
                    <input
                      className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors font-mono uppercase"
                      placeholder="e.g. $IGNX"
                      value={symbol}
                      maxLength={12}
                      onChange={(e) => setSymbol(e.target.value)}
                      disabled={Boolean(submittedHash)}
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="text-sm text-muted block mb-1">Description</label>
                <textarea
                  className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors min-h-[80px]"
                  placeholder="What's this token about?"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
            </FormSection>

            <FormSection n={2} title="Look & socials" hint="The banner on your token page and where people find you.">
              <ImagePicker label="Banner (wide)" file={bannerFile} onChange={setBannerFile} aspect="w-full h-32 rounded-lg" aspectRatio={3} ratioLabel="3:1 (wide)" />
              <div>
                <label className="text-sm text-muted block mb-2">Socials (optional)</label>
                <MainSocialFields
                  value={{ website, twitter, telegram, discord }}
                  onChange={(p) => {
                    if (p.website !== undefined) setWebsite(p.website);
                    if (p.twitter !== undefined) setTwitter(p.twitter);
                    if (p.telegram !== undefined) setTelegram(p.telegram);
                    if (p.discord !== undefined) setDiscord(p.discord);
                  }}
                  disabled={Boolean(submittedHash)}
                />
              </div>
              <ExtraSocialsEditor
                rows={extraSocials}
                onChange={setExtraSocials}
                label="More links"
                hint="TikTok, YouTube, GitHub, a whitepaper… or any custom link with its own icon."
                disabled={Boolean(submittedHash)}
              />
            </FormSection>

            <FormSection n={3} title="Launch" hint="Optional first buy, and where trading fees go — fixed at launch.">
              <div>
                <label className="text-sm text-muted block mb-1">
                  First buy (optional) — buy your own token the instant it launches
                </label>
                <input
                  className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors font-mono"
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
              <FeeModeChoice creatorFees={creatorFees} onChange={setCreatorFees} disabled={Boolean(submittedHash)} />
            </FormSection>
          </div>

          <aside className="space-y-4 lg:sticky lg:top-28">
            <TokenPreviewCard
              name={name}
              symbol={symbol}
              description={description}
              logoFile={logoFile}
              bannerFile={bannerFile}
              socials={{ website, twitter, telegram, discord }}
              extraSocials={extraSocials}
              creatorFees={creatorFees}
            />
            <Panel className={STILL_PANEL}>
              <div className="space-y-3">
                <LaunchSummary
                  creatorFees={creatorFees}
                  launchFee={launchFee}
                  firstBuyWei={firstBuyWei}
                  predictedTokensOut={predictedTokensOut}
                  totalRequired={totalRequired}
                  minWalletBalance={minWalletBalance}
                  balance={ethBalance.data?.value}
                  currency={chainConfig.nativeCurrencyLabel}
                />

                {walletBalanceInsufficient && <p className="text-red-400 text-sm">Balance below minimum required to launch.</p>}
                {!walletBalanceInsufficient && !feeAffordable && <p className="text-red-400 text-sm">Insufficient balance for launch fee + first buy.</p>}
                {cooldownActive && <p className="text-gold-lite text-sm">Cooldown active — {cooldownLabel} remaining.</p>}
                {prepError && <p className="text-red-400 text-sm">{prepError}</p>}
                {launchError && <p className="text-red-400 text-sm">{launchError}</p>}

                {!submittedHash ? (
                  // Button has no width prop; the launch button is the card's
                  // one action, so it spans the card.
                  <div className="pt-1 [&>button]:w-full">
                    <Button onClick={handleCreate} disabled={!canSubmit || isSubmitting}>
                      {isPreparing ? "Uploading images…" : isSubmitting ? "Confirm in wallet…" : "Launch token"}
                    </Button>
                  </div>
                ) : (
                  <div className="text-sm space-y-1">
                    <p className="text-muted">
                      {receipt.isLoading && "Waiting for confirmation…"}
                      {receipt.isSuccess && !launchedToken && "Confirmed — reading launch event…"}
                      {launchedToken && "Launched!"}
                    </p>
                    <a href={`${chainConfig.explorerUrl}/tx/${submittedHash}`} target="_blank" rel="noreferrer" className="underline text-ignite text-xs">
                      View transaction
                    </a>
                  </div>
                )}
              </div>
            </Panel>
          </aside>
        </div>
      </main>
      {launchedToken && snapshot && (
        <LaunchedModal
          tokenAddress={launchedToken}
          tokenPageHref={tokenHref(chainConfig.slug, launchedToken, subdomain)}
          name={name.trim()}
          symbol={symbol.trim()}
          metadataStatus={metaStatus === "done" ? "saved" : metaStatus === "failed" ? "failed" : "saving"}
          onSaveExtras={
            hasOffchainExtras(snapshot)
              ? async () => {
                  // As in the V2 form: if the background sync gave up, run it again before the signature, so the
                  // uploaded banner always has a row to attach to.
                  if (metaStatus !== "done") {
                    setMetaStatus("saving");
                    const ok = await syncLaunchMetadata(chainConfig.chainId, launchedToken);
                    setMetaStatus(ok ? "done" : "failed");
                    if (!ok) throw new Error("Your token is not indexed yet. Try again in a minute");
                  }
                  await saveSignedLaunchMetadata(chainConfig.chainId, launchedToken, snapshot, signMessageAsync);
                }
              : undefined
          }
        />
      )}
    </PageChrome>
  );
}
