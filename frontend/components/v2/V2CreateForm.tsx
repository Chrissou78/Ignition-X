"use client";

// The create page for an Ignition X V2 launch, shown instead of the V1 page when V2 is enabled for the chain.
// It keeps V1's flow (logo upload, one createToken transaction, banner and metadata cache write afterwards,
// the launched pop-up) and its two-column layout with the live preview, and adds what V2 lets a creator choose:
// the pair, a creator tax, where each fee share goes, launch protection, stealth and an ERC-20 first buy.
import { useEffect, useMemo, useState } from "react";
import { decodeEventLog, formatUnits, type Address } from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import type { ChainUiConfig } from "@/config/chains";
import { erc20Abi } from "@/config/abis";
import { v2Abis, type V2ChainConfig } from "@/config/v2";
import { formatNumber } from "@/lib/format";
import { uploadTokenMedia, saveLaunchMetadata } from "@/lib/api";
import { ExtraSocial, CUSTOM_SOCIAL_PLATFORM } from "@/lib/socialPlatforms";
import { supabase } from "@/lib/supabase";
import { useSubdomain } from "@/lib/subdomain-context";
import { tokenHref } from "@/lib/routes";
import {
  CREATION_FEE, DEST, MAX_CREATOR_TAX_BPS, TAX_STEP_BPS, LAUNCH_COOLDOWN_SECONDS, isNativePair, isValidTicker,
  msgValueFor, buildLaunchParams, validateV2Form, parseFirstBuy, parseWhitelist, previewFirstBuyTokens, taxPercentToBps,
  type Dest, type V2FormState, type TokenInfo,
} from "@/lib/v2/createParams";
import { TOTAL_SUPPLY, TOKEN_DECIMALS } from "@/lib/v2/math";
import { useV2Pairs } from "@/hooks/v2/useV2Pairs";
import { useV2Tx } from "@/hooks/v2/useV2Tx";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ImagePicker } from "@/components/ImagePicker";
import { ExtraSocialsEditor } from "@/components/ExtraSocialsEditor";
import { FormSection, STILL_PANEL } from "@/components/create/FormSection";
import { MainSocialFields } from "@/components/create/MainSocialFields";
import { TokenPreviewCard } from "@/components/create/TokenPreviewCard";
import { V2LaunchSummary } from "@/components/create/LaunchSummary";
import { LaunchedModal } from "@/components/create/LaunchedModal";
import { PairChoice, PairLogo } from "@/components/v2/PairChoice";
import { DestinationChoice, destLabel } from "@/components/v2/DestinationChoice";
import { WhitelistEditor } from "@/components/v2/WhitelistEditor";
import { StealthChoice } from "@/components/v2/StealthChoice";

const SLIPPAGE_CHOICES = [50, 100, 200, 500];
const INPUT =
  "w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors disabled:opacity-60";

function useNowSeconds() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function V2CreateForm({ chainConfig, v2 }: { chainConfig: ChainUiConfig; v2: V2ChainConfig }) {
  const subdomain = useSubdomain();
  const { address: sender } = useAccount();
  const chainId = v2.chainId;
  const now = useNowSeconds();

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

  // Stakers by default for both shares: it is what gives holders something, so taking the fees yourself or
  // burning them is a deliberate choice, as in V1.
  const [baseDest, setBaseDest] = useState<Dest>(DEST.Stakers);
  const [taxDest, setTaxDest] = useState<Dest>(DEST.Stakers);
  const [taxBps, setTaxBps] = useState(0);
  const [stealthMinutes, setStealthMinutes] = useState(0);
  const [whitelist, setWhitelist] = useState("");
  const [firstBuy, setFirstBuy] = useState("");
  const [slippageBps, setSlippageBps] = useState(100);
  const [pairAddress, setPairAddress] = useState<string | null>(null);

  const [launchedToken, setLaunchedToken] = useState<Address | null>(null);
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [metaStatus, setMetaStatus] = useState<"idle" | "saving" | "done" | "failed">("idle");
  const [launchFinished, setLaunchFinished] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [preparedLogoUrl, setPreparedLogoUrl] = useState<string | null>(null);

  const tx = useV2Tx(chainId);
  const { enabledPairs, isLoading: pairsLoading } = useV2Pairs(chainId);
  // Until the creator picks, the first pair the factory can price is selected (ETH, as the factory lists it).
  const pair = enabledPairs.find((p) => p.address.toLowerCase() === pairAddress?.toLowerCase()) ?? enabledPairs.find((p) => p.previewRange !== null);
  const native = pair ? isNativePair(pair.address) : true;
  const pairSymbol = pair?.symbol ?? "ETH";
  const pairDecimals = pair?.decimals ?? 18;

  const ethBalance = useBalance({ address: sender, chainId, query: { enabled: Boolean(sender) } });
  const creationFeeQuery = useReadContract({ address: v2.factory, abi: v2Abis.factory, functionName: "creationFee", chainId });
  const lastLaunchQuery = useReadContract({
    address: v2.factory, abi: v2Abis.factory, functionName: "lastLaunchAt", args: sender ? [sender] : undefined, chainId,
    query: { enabled: Boolean(sender) },
  });
  const tickerValid = isValidTicker(symbol);
  const tickerQuery = useReadContract({
    address: v2.factory, abi: v2Abis.factory, functionName: "isTickerTaken", args: [symbol.trim()], chainId,
    query: { enabled: tickerValid },
  });
  const erc20Pair = pair && !native ? pair.address : undefined;
  const pairBalanceQuery = useReadContract({
    address: erc20Pair, abi: erc20Abi, functionName: "balanceOf", args: sender ? [sender] : undefined, chainId,
    query: { enabled: Boolean(erc20Pair && sender) },
  });
  const allowanceQuery = useReadContract({
    address: erc20Pair, abi: erc20Abi, functionName: "allowance", args: sender ? [sender, v2.factory] : undefined, chainId,
    query: { enabled: Boolean(erc20Pair && sender) },
  });

  const creationFee = (creationFeeQuery.data as bigint | undefined) ?? CREATION_FEE;
  const lastLaunchAt = lastLaunchQuery.data as bigint | undefined;
  const cooldownEndsAt = lastLaunchAt && lastLaunchAt > 0n ? Number(lastLaunchAt) + LAUNCH_COOLDOWN_SECONDS : null;
  const tickerTaken = tickerValid && tickerQuery.data === true;
  const pairBalance = native ? ethBalance.data?.value : (pairBalanceQuery.data as bigint | undefined);
  const allowance = allowanceQuery.data as bigint | undefined;

  const firstBuyRaw = parseFirstBuy(firstBuy, pairDecimals) ?? 0n;
  // The first buy's output is computed from the launch's own range (see previewFirstBuyTokens): the pool the
  // buy trades against does not exist until the launch transaction creates it, so there is nothing to quote.
  const preview = useMemo(
    () => (pair?.previewRange && firstBuyRaw > 0n ? previewFirstBuyTokens(pair.previewRange, firstBuyRaw, taxBps) : null),
    [pair?.previewRange, firstBuyRaw, taxBps],
  );

  const formState: V2FormState = {
    name, symbol, pair: (pair?.address ?? "") as Address, pairDecimals, baseDest, taxDest, taxBps, stealthMinutes, whitelist,
    firstBuy, slippageBps, expectedTokensOut: preview?.tokensOut ?? 0n,
  };
  const errors = validateV2Form(formState, {
    isTickerTaken: tickerTaken, cooldownEndsAt, now, firstBuyExceedsCurve: preview ? !preview.fillsCurve : false,
  });
  const msgValue = msgValueFor(formState, creationFee);

  const ethShort = ethBalance.data ? ethBalance.data.value < msgValue : false;
  const pairShort = !native && firstBuyRaw > 0n && pairBalance !== undefined && pairBalance < firstBuyRaw;
  const needsApproval = !native && firstBuyRaw > 0n && allowance !== undefined && allowance < firstBuyRaw;
  const busy = isPreparing || tx.isPending || Boolean(submittedHash);

  const blockers: string[] = [...errors];
  if (ethShort) blockers.push(native && firstBuyRaw > 0n ? "Not enough ETH for the creation fee and the first buy." : "Not enough ETH for the creation fee.");
  if (pairShort) blockers.push(`Not enough ${pairSymbol} for the first buy.`);
  const canLaunch = Boolean(sender) && Boolean(pair) && blockers.length === 0 && !needsApproval && !busy;

  async function handleApprove() {
    if (!pair || native) return;
    await tx.run(async () => {
      await tx.send(`Approve ${pairSymbol}`, { address: pair.address, abi: erc20Abi, functionName: "approve", args: [v2.factory, firstBuyRaw] });
      await allowanceQuery.refetch();
    });
  }

  async function handleCreate() {
    if (!sender || !pair || !tx.publicClient) return;
    setPrepError(null);

    // The logo is part of the on-chain TokenInfo, so it has to exist before the transaction.
    let logoUrl = "";
    if (logoFile) {
      setIsPreparing(true);
      try {
        logoUrl = await uploadTokenMedia(logoFile, `pending-${sender.toLowerCase()}-${Date.now()}`, "logo");
        setPreparedLogoUrl(logoUrl);
      } catch {
        setIsPreparing(false);
        setPrepError("Logo upload failed. Please retry before launching.");
        return;
      }
      setIsPreparing(false);
    }

    const info: TokenInfo = {
      deployer: sender,
      logo: logoUrl,
      description: description.trim(),
      socials: { telegram: telegram.trim(), twitter: twitter.trim(), discord: discord.trim(), website: website.trim(), farcaster: "" },
    };
    const params = buildLaunchParams(formState, info);

    await tx.run(async () => {
      const hash = await tx.send("Launching", {
        address: v2.factory, abi: v2Abis.factory, functionName: "createToken", args: [params], value: msgValue,
      });
      setSubmittedHash(hash);
      const receipt = await tx.publicClient!.getTransactionReceipt({ hash });
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== v2.factory.toLowerCase()) continue;
        try {
          const decoded = decodeEventLog({ abi: v2Abis.factory, data: log.data, topics: log.topics, eventName: "TokenLaunchedV2" });
          setLaunchedToken(decoded.args.token as Address);
          return;
        } catch {}
      }
      throw new Error("The launch was confirmed but its event was not found. Check the transaction.");
    });
  }

  // Banner + Supabase cache write happens after the deploy (the banner is not on chain), as in V1.
  useEffect(() => {
    if (!launchedToken) return;
    (async () => {
      setMetaStatus("saving");
      const { data: chainRow, error: chainRowError } = await supabase.from("chains").select("id").eq("slug", chainConfig.slug).single();
      if (chainRowError || !chainRow) {
        setMetaStatus("failed");
        setLaunchFinished(true);
        return;
      }
      let bannerUrl: string | undefined;
      try { if (bannerFile) bannerUrl = await uploadTokenMedia(bannerFile, launchedToken, "banner"); }
      catch (e) { console.error("Banner upload failed:", e); }
      try {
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
      setLaunchFinished(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchedToken]);

  const locked = Boolean(submittedHash);
  const whitelistCount = parseWhitelist(whitelist).addresses.length;
  const tokensOutPct = preview ? (Number(preview.tokensOut) / 10 ** TOKEN_DECIMALS / TOTAL_SUPPLY) * 100 : 0;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-6xl mx-auto px-4 pt-28 pb-16">
        <div className="text-center mb-8">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Ignition X · fair launch · LP locked</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Launch a token</h1>
          <p className="text-muted text-sm mt-2">
            Deploys your token, seeds Uniswap V4 liquidity behind the Ignition X hook, and locks it permanently, all in one transaction.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] gap-6 items-start">
          <div className="space-y-6 min-w-0">
            <FormSection n={1} title="Identity" hint="What your token is called and what it's about.">
              <div className="flex flex-col sm:flex-row gap-5">
                <div className="shrink-0">
                  <ImagePicker label="Logo (square)" file={logoFile} onChange={setLogoFile} aspect="w-24 h-24 rounded-full" aspectRatio={1} ratioLabel="1:1 (square)" />
                </div>
                <div className="flex-1 min-w-0 space-y-4">
                  <div>
                    <label className="text-sm text-muted block mb-1">Token name</label>
                    <input className={INPUT} placeholder="e.g. Ignition X" value={name} onChange={(e) => setName(e.target.value)} disabled={locked} />
                  </div>
                  <div>
                    <label className="text-sm text-muted block mb-1">Ticker (1 to 12 letters or digits)</label>
                    <input
                      className={`${INPUT} font-mono uppercase`}
                      placeholder="e.g. IGNX"
                      value={symbol}
                      maxLength={12}
                      // The factory accepts only ASCII letters and digits, so anything else (a leading $, a
                      // space) is dropped as it is typed rather than left for an error.
                      onChange={(e) => setSymbol(e.target.value.replace(/[^A-Za-z0-9]/g, ""))}
                      disabled={locked}
                    />
                    {tickerTaken && <p className="text-xs text-red-400 mt-1">Already taken.</p>}
                    {tickerValid && !tickerTaken && tickerQuery.data === false && <p className="text-xs text-green mt-1">Available.</p>}
                  </div>
                </div>
              </div>
              <div>
                <label className="text-sm text-muted block mb-1">Description</label>
                <textarea
                  className={`${INPUT} min-h-[80px]`}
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
                  disabled={locked}
                />
              </div>
              <ExtraSocialsEditor
                rows={extraSocials}
                onChange={setExtraSocials}
                label="More links"
                hint="TikTok, YouTube, GitHub, a whitepaper… or any custom link with its own icon."
                disabled={locked}
              />
            </FormSection>

            <FormSection n={3} title="Pair" hint="What your token trades against. Every pair starts at about the same ETH market cap.">
              <PairChoice
                pairs={enabledPairs}
                loading={pairsLoading}
                selected={pair?.address}
                onChange={(p) => setPairAddress(p.address)}
                disabled={locked}
              />
            </FormSection>

            <FormSection n={4} title="Fees" hint="Every trade pays 1%: half to the platform, half to the destination you choose. Fixed at launch.">
              <DestinationChoice label="Where the 0.5% base share goes" value={baseDest} onChange={setBaseDest} disabled={locked} />
              <div className="border-t border-line pt-4">
                <div className="flex items-baseline justify-between gap-3 mb-2">
                  <label htmlFor="v2-tax" className="text-sm text-muted">Creator tax (optional)</label>
                  <span className="font-mono text-sm text-cream">{taxBps === 0 ? "None" : `${taxBps / 100}%`}</span>
                </div>
                <input
                  id="v2-tax"
                  type="range"
                  min={0}
                  max={MAX_CREATOR_TAX_BPS / 100}
                  step={TAX_STEP_BPS / 100}
                  value={taxBps / 100}
                  disabled={locked}
                  onChange={(e) => setTaxBps(taxPercentToBps(Number(e.target.value)))}
                  className="w-full accent-[#3AA8FF]"
                />
                <p className="text-[11px] text-muted leading-relaxed mt-1.5">
                  Charged on top of the 1%, on every buy and sell, up to {MAX_CREATOR_TAX_BPS / 100}%. Traders see the total. It is fixed at launch.
                </p>
              </div>
              {taxBps > 0 && <DestinationChoice label="Where the creator tax goes" value={taxDest} onChange={setTaxDest} disabled={locked} />}
            </FormSection>

            <FormSection n={5} title="Launch protection" hint="Snipers pay for being first; people you trust can skip it.">
              <div className="rounded-lg border border-ignite/30 bg-ignite/[0.06] px-3 py-2.5 text-xs text-cream leading-relaxed">
                Snipe tax: 99% → 66% → 33% → 0 over the first 3 seconds, on buys only, paid to the platform. Your own first buy is exempt.
              </div>
              <WhitelistEditor value={whitelist} onChange={setWhitelist} disabled={locked} />
            </FormSection>

            <FormSection n={6} title="Stealth" hint="Optionally keep the launch out of the lists for a while.">
              <StealthChoice value={stealthMinutes} onChange={setStealthMinutes} disabled={locked} />
            </FormSection>

            <FormSection n={7} title="First buy" hint="Optional. Buy your own token the instant it launches, with no snipe tax.">
              <div>
                <label className="text-sm text-muted block mb-1">Amount ({pairSymbol})</label>
                <div className="relative">
                  <input
                    className={`${INPUT} font-mono pr-20`}
                    placeholder="0.0"
                    inputMode="decimal"
                    value={firstBuy}
                    onChange={(e) => setFirstBuy(e.target.value)}
                    disabled={locked}
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5 text-xs text-muted pointer-events-none">
                    <PairLogo symbol={pairSymbol} size={16} /> {pairSymbol}
                  </span>
                </div>
                {pairBalance !== undefined && (
                  <p className="text-[11px] text-muted mt-1">Balance: {formatNumber(Number(formatUnits(pairBalance, pairDecimals)), 6)} {pairSymbol}</p>
                )}
                {preview && preview.tokensOut > 0n && (
                  <p className="text-xs text-green mt-1">
                    ≈ {formatNumber(Number(preview.tokensOut) / 10 ** TOKEN_DECIMALS, 0)} tokens ({formatNumber(tokensOutPct, 2)}% of supply)
                  </p>
                )}
                {firstBuyRaw > 0n && (
                  <p className="text-[11px] text-muted mt-1">
                    It pays the same 1%{taxBps > 0 ? ` plus ${taxBps / 100}%` : ""} fee as any buy, which is taken from the amount.
                  </p>
                )}
              </div>
              {firstBuyRaw > 0n && (
                <div>
                  <label className="text-sm text-muted block mb-1">Slippage</label>
                  <div className="flex gap-2 flex-wrap">
                    {SLIPPAGE_CHOICES.map((b) => (
                      <button
                        key={b}
                        type="button"
                        disabled={locked}
                        onClick={() => setSlippageBps(b)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors ${
                          slippageBps === b ? "border-ignite/70 bg-ignite/[0.08] text-cream" : "border-line text-muted hover:border-ignite/40"
                        }`}
                      >
                        {b / 100}%
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted leading-relaxed mt-1.5">
                    The launch range is priced from the pair's recent price when the transaction lands, so the first buy reverts rather than
                    return less than this.
                  </p>
                </div>
              )}
              {needsApproval && (
                <div className="rounded-lg border border-line px-3 py-3 space-y-2">
                  <p className="text-xs text-muted leading-relaxed">
                    The launch takes your first buy from your wallet, so it needs your approval to move exactly{" "}
                    <span className="font-mono text-cream">{formatUnits(firstBuyRaw, pairDecimals)} {pairSymbol}</span>.
                  </p>
                  <Button variant="ignite" size="sm" onClick={handleApprove} disabled={!sender || tx.isPending || locked}>
                    {tx.step ? `${tx.step}…` : `Approve ${pairSymbol}`}
                  </Button>
                </div>
              )}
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
              creatorFees={baseDest === DEST.Creator}
              v2={{ pairSymbol, baseDestLabel: destLabel(baseDest), taxBps, stealthMinutes }}
            />
            <Panel className={STILL_PANEL}>
              <div className="space-y-3">
                <V2LaunchSummary
                  v={{
                    pairSymbol, pairDecimals, native, taxBps,
                    baseDestLabel: destLabel(baseDest), taxDestLabel: destLabel(taxDest),
                    stealthMinutes, whitelistCount, creationFee, firstBuy: firstBuyRaw,
                    tokensOut: preview?.tokensOut ?? 0n,
                    ethBalance: ethBalance.data?.value, pairBalance,
                  }}
                />

                {blockers.length > 0 && (
                  <ul className="space-y-1">
                    {blockers.map((m) => (
                      <li key={m} className={`text-sm break-words ${m.startsWith("Launch cooldown") ? "text-gold-lite" : "text-red-400"}`}>{m}</li>
                    ))}
                  </ul>
                )}
                {!sender && <p className="text-muted text-sm">Connect your wallet to launch.</p>}
                {needsApproval && blockers.length === 0 && <p className="text-muted text-sm">Approve {pairSymbol} for the first buy, then launch.</p>}
                {prepError && <p className="text-red-400 text-sm">{prepError}</p>}
                {tx.error && <p className="text-red-400 text-sm">{tx.error}</p>}

                {!submittedHash ? (
                  <div className="pt-1 [&>button]:w-full">
                    <Button variant="ignite" onClick={handleCreate} disabled={!canLaunch}>
                      {isPreparing ? "Uploading logo…" : tx.step === "Launching" ? "Confirm in wallet…" : "Launch token"}
                    </Button>
                  </div>
                ) : (
                  <div className="text-sm space-y-1">
                    <p className="text-muted">
                      {!launchedToken && "Confirmed, reading the launch event…"}
                      {launchedToken && metaStatus === "saving" && "Uploading banner & caching metadata…"}
                      {launchedToken && metaStatus !== "saving" && "Launched!"}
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
      {launchFinished && launchedToken && (
        <LaunchedModal
          tokenAddress={launchedToken}
          tokenPageHref={tokenHref(chainConfig.slug, launchedToken, subdomain)}
          name={name.trim()}
          symbol={symbol.trim()}
          metadataFailed={metaStatus === "failed"}
        />
      )}
    </PageChrome>
  );
}
