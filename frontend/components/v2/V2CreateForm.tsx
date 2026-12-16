"use client";

// The create page for an Ignition X V2 launch, shown instead of the V1 page when V2 is enabled for the chain.
// It keeps V1's flow (logo upload, one createToken transaction, banner and metadata cache write afterwards,
// the launched pop-up) and its two-column layout with the live preview, and adds what V2 lets a creator choose:
// the pair, a creator tax, where each fee share goes, launch protection, stealth and an ERC-20 first buy.
import { useEffect, useMemo, useState } from "react";
import { decodeEventLog, formatUnits, type Address, type Hex } from "viem";
import { useAccount, useBalance, useReadContract } from "wagmi";
import type { ChainUiConfig } from "@/config/chains";
import { erc20Abi } from "@/config/abis";
import { v2Abis, type V2ChainConfig } from "@/config/v2";
import { formatNumber } from "@/lib/format";
import { uploadTokenMedia } from "@/lib/api";
import { syncLaunchMetadata, usableExtraSocials } from "@/lib/launchMetadata";
import { encodeLaunchExtras } from "@/lib/launchExtrasSuffix";
import { ExtraSocial } from "@/lib/socialPlatforms";
import { useSubdomain } from "@/lib/subdomain-context";
import { tokenHref } from "@/lib/routes";
import { withLaunchedTx } from "@/lib/v2/justLaunched";
import {
  CREATION_FEE, DEST, MAX_CREATOR_TAX_BPS, MAX_WHITELIST, TAX_STEP_BPS, LAUNCH_COOLDOWN_SECONDS, isNativePair, isValidTicker,
  isWalletCode, defaultSlippageBps, msgValueFor, buildLaunchParams, validateV2Form, parseFirstBuy, parseWhitelist, previewFirstBuyTokens, taxPercentToBps,
  type Dest, type V2FormState, type TokenInfo, type LaunchParams,
} from "@/lib/v2/createParams";
import { TOTAL_SUPPLY, TOKEN_DECIMALS } from "@/lib/v2/math";
import { factoryErrorMessage } from "@/lib/v2/factoryErrors";
import { useV2Pairs } from "@/hooks/v2/useV2Pairs";
import { useV2Tx, V2TxRevertedError } from "@/hooks/v2/useV2Tx";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ImagePicker } from "@/components/ImagePicker";
import { ExtraSocialsEditor } from "@/components/ExtraSocialsEditor";
import { CollapsibleFormSection, FormSection, STILL_PANEL } from "@/components/create/FormSection";
import { MainSocialFields } from "@/components/create/MainSocialFields";
import { TokenPreviewCard } from "@/components/create/TokenPreviewCard";
import { V2LaunchSummary } from "@/components/create/LaunchSummary";
import { LaunchedModal } from "@/components/create/LaunchedModal";
import { PairChoice, PairLogo } from "@/components/v2/PairChoice";
import { DestinationChoice, destLabel } from "@/components/v2/DestinationChoice";
import { WhitelistEditor } from "@/components/v2/WhitelistEditor";
import { StealthChoice } from "@/components/v2/StealthChoice";
import { normalizeUrl } from "@/lib/url-safety";

const SLIPPAGE_CHOICES = [50, 100, 200, 300, 500];

// The call the launch is simulated with, before the wallet prompt and again to explain a mined revert.
interface LaunchRequest {
  account: Address;
  address: Address;
  abi: typeof v2Abis.factory;
  functionName: "createToken";
  args: readonly [LaunchParams];
  value: bigint;
  /** The banner and extra links appended to the call (lib/launchExtrasSuffix.ts); the factory ignores them. */
  dataSuffix?: Hex;
}

// What the post-launch cache write needs, captured when the launch is sent: the form is locked from then on,
// but the pop-up and the metadata write must say what was launched even if anything on the page changes.
interface LaunchSnapshot {
  name: string;
  symbol: string;
  description: string;
  website: string;
  twitter: string;
  telegram: string;
  discord: string;
  extraSocials: ExtraSocial[];
  bannerUrl: string | undefined;
  logoUrl: string | undefined;
}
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
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [stealthMinutes, setStealthMinutes] = useState(0);
  const [whitelist, setWhitelist] = useState("");
  const [firstBuy, setFirstBuy] = useState("");
  // null until the creator picks one, so the default follows the pair (see defaultSlippageBps).
  const [slippageChoice, setSlippageChoice] = useState<number | null>(null);
  const [pairAddress, setPairAddress] = useState<string | null>(null);

  const [launchedToken, setLaunchedToken] = useState<Address | null>(null);
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [metaStatus, setMetaStatus] = useState<"idle" | "saving" | "done" | "failed">("idle");
  const [isPreparing, setIsPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);
  // True from the click on Launch until the attempt has failed or been sent; after the send submittedHash holds it.
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  // A problem with a transaction that was sent: it reverted, or it was mined without the event we look for.
  const [notice, setNotice] = useState<{ message: string; hash: Hex } | null>(null);
  const [snapshot, setSnapshot] = useState<LaunchSnapshot | null>(null);
  // Whether each whitelisted address is a wallet (true) or has contract code (false), by lower-cased address.
  const [walletCheck, setWalletCheck] = useState<Record<string, boolean>>({});

  const tx = useV2Tx(chainId);
  const { enabledPairs, isLoading: pairsLoading, isFetching: pairsFetching, unreadable: pairsUnreadable, refetch: refetchPairs } = useV2Pairs(chainId);
  // Until the creator picks, the first pair the factory can price is selected (ETH, as the factory lists it).
  const pair = enabledPairs.find((p) => p.address.toLowerCase() === pairAddress?.toLowerCase()) ?? enabledPairs.find((p) => p.previewRange !== null);
  const native = pair ? isNativePair(pair.address) : true;
  const pairSymbol = pair?.symbol ?? chainConfig.nativeCurrencyLabel;
  const pairDecimals = pair?.decimals ?? 18;
  const slippageBps = slippageChoice ?? defaultSlippageBps(native);
  // Locked from the click on Launch (and while an approval is pending) through to the end, so nothing the launch
  // was built from can change under it.
  const locked = launching || isPreparing || tx.isPending || Boolean(submittedHash);

  const ethBalance = useBalance({ address: sender, chainId, query: { enabled: Boolean(sender) } });
  const creationFeeQuery = useReadContract({ address: v2.factory, abi: v2Abis.factory, functionName: "creationFee", chainId });
  const cooldownQuery = useReadContract({ address: v2.factory, abi: v2Abis.factory, functionName: "LAUNCH_COOLDOWN", chainId });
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
  // The cooldown comes from the contract like the creation fee; the constant is the fallback while it loads.
  const cooldownSeconds = cooldownQuery.data !== undefined ? Number(cooldownQuery.data as bigint) : LAUNCH_COOLDOWN_SECONDS;
  const cooldownEndsAt = lastLaunchAt && lastLaunchAt > 0n ? Number(lastLaunchAt) + cooldownSeconds : null;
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

  // The factory refuses a whitelist entry that is a contract. It is cheap to know first (at most ten getCode
  // reads), so the entries are checked as they are typed and a contract is named in the form instead of failing
  // at the wallet. A failed read is treated as a wallet: the simulation before the wallet prompt still decides.
  const whitelistAddresses = useMemo(() => parseWhitelist(whitelist).addresses.slice(0, MAX_WHITELIST), [whitelist]);
  const publicClient = tx.publicClient;
  useEffect(() => {
    if (!publicClient) return;
    const todo = whitelistAddresses.filter((a) => !(a.toLowerCase() in walletCheck));
    if (todo.length === 0) return;
    let cancelled = false;
    Promise.all(
      todo.map(async (a) => {
        try {
          return [a.toLowerCase(), isWalletCode(await publicClient.getCode({ address: a }))] as const;
        } catch {
          return [a.toLowerCase(), true] as const;
        }
      }),
    ).then((rows) => {
      if (!cancelled) setWalletCheck((prev) => ({ ...prev, ...Object.fromEntries(rows) }));
    });
    return () => { cancelled = true; };
  }, [whitelistAddresses, publicClient, walletCheck]);
  const whitelistChecking = whitelistAddresses.some((a) => !(a.toLowerCase() in walletCheck));
  const contractEntries = whitelistAddresses.filter((a) => walletCheck[a.toLowerCase()] === false);
  const protocolAddresses = [v2.factory, v2.hook, v2.escrow, v2.poolManager, ...v2.universalRouters];

  const formState: V2FormState = {
    name, symbol, pair: (pair?.address ?? "") as Address, pairDecimals, baseDest, taxDest, taxBps, stealthMinutes, whitelist,
    firstBuy, slippageBps, expectedTokensOut: preview?.tokensOut ?? 0n,
  };
  const errors = validateV2Form(formState, {
    isTickerTaken: tickerTaken, cooldownEndsAt, now, firstBuyExceedsCurve: preview ? !preview.fillsCurve : false,
    protocolAddresses, contractWhitelistEntries: contractEntries,
  });
  const msgValue = msgValueFor(formState, creationFee);

  const ethShort = ethBalance.data ? ethBalance.data.value < msgValue : false;
  const pairShort = !native && firstBuyRaw > 0n && pairBalance !== undefined && pairBalance < firstBuyRaw;
  const needsApproval = !native && firstBuyRaw > 0n && allowance !== undefined && allowance < firstBuyRaw;
  // An ERC-20 first buy needs the wallet's balance and allowance; until they have loaded neither the shortfall
  // nor the approval step can be judged, so Launch waits for them.
  const balancesLoading = !native && firstBuyRaw > 0n && Boolean(sender) && (pairBalance === undefined || allowance === undefined);

  const blockers: string[] = [...errors];
  if (whitelistChecking) blockers.push("Checking the whitelisted addresses…");
  if (balancesLoading) blockers.push(`Loading your ${pairSymbol} balance and allowance…`);
  if (ethShort) blockers.push(native && firstBuyRaw > 0n ? `Not enough ${chainConfig.nativeCurrencyLabel} for the creation fee and the first buy.` : `Not enough ${chainConfig.nativeCurrencyLabel} for the creation fee.`);
  if (pairShort) blockers.push(`Not enough ${pairSymbol} for the first buy.`);
  const canLaunch = Boolean(sender) && Boolean(pair) && blockers.length === 0 && !needsApproval && !locked;

  async function handleApprove() {
    if (!pair || native) return;
    await tx.run(async () => {
      await tx.send(`Approve ${pairSymbol}`, { address: pair.address, abi: erc20Abi, functionName: "approve", args: [v2.factory, firstBuyRaw] });
      await allowanceQuery.refetch();
    });
  }

  async function handleCreate() {
    if (!sender || !pair || !tx.publicClient) return;
    const client = tx.publicClient;
    setPrepError(null);
    setLaunchError(null);
    setNotice(null);
    setLaunching(true);
    let sentHash: Hex | undefined;
    let request: LaunchRequest | undefined;
    try {
      // Both images are uploaded before the transaction: the logo is part of the on-chain TokenInfo, and a
      // banner that fails must stop the launch here, while the user can still retry, instead of leaving a live
      // token without the banner it was launched with.
      let logoUrl = "";
      let bannerUrl = "";
      if (logoFile || bannerFile) {
        setIsPreparing(true);
        const pendingKey = `pending-${sender.toLowerCase()}-${Date.now()}`;
        try {
          if (logoFile) {
            try {
              logoUrl = await uploadTokenMedia(logoFile, pendingKey, "logo");
            } catch (e) {
              setPrepError(`Logo upload failed (${(e as Error)?.message ?? "upload failed"}). Nothing was launched; please retry.`);
              return;
            }
          }
          if (bannerFile) {
            try {
              bannerUrl = await uploadTokenMedia(bannerFile, pendingKey, "banner");
            } catch (e) {
              setPrepError(`Banner upload failed (${(e as Error)?.message ?? "upload failed"}). Nothing was launched; retry, or remove the banner to launch without one.`);
              return;
            }
          }
        } finally {
          setIsPreparing(false);
        }
      }
      setSnapshot({
        name: name.trim(), symbol: symbol.trim(), description, website, twitter, telegram, discord, extraSocials,
        bannerUrl: bannerUrl || undefined,
        logoUrl: logoUrl || undefined,
      });

      const info: TokenInfo = {
        deployer: sender,
        logo: logoUrl,
        description: description.trim(),
        socials: { telegram: telegram.trim(), twitter: twitter.trim(), discord: discord.trim(), website: normalizeUrl(website), farcaster: "" },
      };
      const params = buildLaunchParams(formState, info);
      // The banner and extra links have no on-chain field, so they ride in the launch transaction itself, after the
      // call data the factory reads; the server saves them from it with the logo (lib/launchExtrasSuffix.ts).
      let dataSuffix: Hex | undefined;
      try {
        dataSuffix = encodeLaunchExtras({ bannerUrl: bannerUrl || undefined, extraSocials: usableExtraSocials(extraSocials) });
      } catch (e) {
        setPrepError((e as Error).message);
        return;
      }
      request = { account: sender, address: v2.factory, abi: v2Abis.factory, functionName: "createToken", args: [params], value: msgValue, dataSuffix };

      // wagmi's write does not simulate, and viem's message for a custom error is only 'the function reverted',
      // so the call is simulated first: a launch the factory would refuse is explained here, before the wallet
      // prompt and before any gas is spent.
      try {
        await client.simulateContract(request);
      } catch (e) {
        setLaunchError(factoryErrorMessage(e) ?? (e as { shortMessage?: string })?.shortMessage ?? "The launch could not be simulated.");
        return;
      }

      await tx.send(
        "Launching",
        { address: v2.factory, abi: v2Abis.factory, functionName: "createToken", args: [params], value: msgValue, dataSuffix },
        (hash) => {
          sentHash = hash;
          setSubmittedHash(hash);
        },
      );
      const receipt = await client.getTransactionReceipt({ hash: sentHash! });
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== v2.factory.toLowerCase()) continue;
        try {
          const decoded = decodeEventLog({ abi: v2Abis.factory, data: log.data, topics: log.topics, eventName: "TokenLaunchedV2" });
          setLaunchedToken(decoded.args.token as Address);
          return;
        } catch {}
      }
      // Mined and successful, so the token exists; only its address could not be read. The form stays locked (a
      // second launch would only hit the cooldown) and the creator is pointed at the transaction.
      setNotice({
        message: "The launch was confirmed, but its launch event could not be found in the receipt, so the token page cannot open automatically. Find your token from the transaction:",
        hash: sentHash!,
      });
    } catch (e) {
      if (e instanceof V2TxRevertedError && request) {
        // Mined and reverted: the form unlocks so it can be fixed. The reason is not in the receipt, so the call
        // is replayed against the block before it.
        setSubmittedHash(undefined);
        let reason: string | undefined;
        try {
          await client.simulateContract({ ...request, blockNumber: e.blockNumber - 1n });
        } catch (replay) {
          reason = factoryErrorMessage(replay);
        }
        setNotice({ message: reason ?? "The launch transaction reverted on chain.", hash: e.hash });
      } else if (sentHash) {
        // Sent but not confirmed (a dropped connection while waiting, say): it may still land, so stay locked.
        setNotice({ message: "The launch was sent, but its confirmation could not be read. Check the transaction:", hash: sentHash });
      } else {
        setLaunchError(factoryErrorMessage(e) ?? (e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message?.split("\n")[0] ?? "Transaction failed.");
      }
    } finally {
      // tx.send sets its step label and only tx.run or tx.reset clears it, and this flow calls send directly, so
      // a rejected prompt or a revert would leave tx.isPending (and with it the lock and the button) stuck until a
      // reload. After a successful send the lock is held by submittedHash, so clearing the label is always safe.
      tx.reset();
      setLaunching(false);
    }
  }

  // The metadata write happens after the deploy (it needs the token address); the banner was uploaded before the
  // launch, in handleCreate. The browser no longer inserts launch_metadata (anyone could have inserted first with a
  // phishing link): the server copies the on-chain TokenInfo into it. That runs here in the background, without a
  // signature, while the launched pop-up is already open; a banner or extra links are saved by the pop-up's button
  // (one signature, from a click). If the creator leaves first, the token page finishes the sync.
  useEffect(() => {
    if (!launchedToken) return;
    let cancelled = false;
    setMetaStatus("saving");
    // With the launch transaction, so the banner and extra links it carries are saved in the same step.
    syncLaunchMetadata(chainConfig.chainId, launchedToken, { txHash: submittedHash ?? undefined }).then((ok) => {
      if (!cancelled) setMetaStatus(ok ? "done" : "failed");
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchedToken]);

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
                  disabled={locked}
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

            <FormSection n={3} title="Pair" hint={`What your token trades against. Every pair starts at about the same ${chainConfig.nativeCurrencyLabel} market cap.`}>
              <PairChoice
                pairs={enabledPairs}
                loading={pairsLoading}
                unreadable={pairsUnreadable}
                retrying={pairsFetching}
                onRetry={() => void refetchPairs()}
                chainName={chainConfig.name}
                selected={pair?.address}
                nativeLabel={chainConfig.nativeCurrencyLabel}
                onChange={(p) => {
                  setPairAddress(p.address);
                  // The default depends on the pair (1% for ETH, 3% for ERC-20), so a pick made for another pair is dropped.
                  setSlippageChoice(null);
                }}
                disabled={locked}
              />
            </FormSection>

            <FormSection n={4} title="Fees" hint="Every trade pays 1%: half to the platform, half to the destination you choose. Fixed at launch.">
              <DestinationChoice label="Where the 0.5% base share goes" value={baseDest} onChange={setBaseDest} disabled={locked} />
            </FormSection>

            {/* Folded by default; the summary always says what is set inside, so nothing hidden here is a surprise. */}
            <CollapsibleFormSection
              n={5}
              title="Optional settings"
              open={optionsOpen}
              onToggle={() => setOptionsOpen((o) => !o)}
              summary={
                <>
                  Creator tax: {taxBps === 0 ? "none" : `${taxBps / 100}%`} · Whitelist:{" "}
                  {whitelistCount === 0 ? "none" : `${whitelistCount} wallet${whitelistCount === 1 ? "" : "s"}`} · Stealth:{" "}
                  {stealthMinutes === 0 ? "off" : `${stealthMinutes} min`}
                </>
              }
            >
              <div>
                <div className="flex items-baseline justify-between gap-3 mb-2">
                  <label htmlFor="v2-tax" className="text-sm font-bold text-cream">Creator tax</label>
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

              <div className="border-t border-line pt-5 space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-cream">Launch protection</h3>
                  <p className="text-xs text-muted mt-1">Snipers pay for being first; people you trust can skip it.</p>
                </div>
                <div className="rounded-lg border border-ignite/30 bg-ignite/[0.06] px-3 py-2.5 text-xs text-cream leading-relaxed">
                  Snipe tax: 99% → 66% → 33% → 0 over the first 3 seconds, on buys only, paid to the platform. Your own first buy is exempt.
                </div>
                <WhitelistEditor value={whitelist} onChange={setWhitelist} disabled={locked} />
              </div>

              <div className="border-t border-line pt-5 space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-cream">Stealth</h3>
                  <p className="text-xs text-muted mt-1">Keep the launch out of the lists for a while.</p>
                </div>
                <StealthChoice value={stealthMinutes} onChange={setStealthMinutes} disabled={locked} />
              </div>
            </CollapsibleFormSection>

            <FormSection n={6} title="First buy" hint="Optional. Buy your own token the instant it launches, with no snipe tax.">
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
                        onClick={() => setSlippageChoice(b)}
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
                    return less than this.{!native && " ERC-20 pairs start at 3% because the range moves in steps of about 2% when that price crosses a tick boundary."}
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
              feeMode={baseDest === DEST.Burn ? "burn" : baseDest === DEST.Creator ? "creator" : "stakers"}
              v2={{ pairSymbol, baseDestLabel: destLabel(baseDest), taxBps, stealthMinutes }}
            />
            <Panel className={STILL_PANEL}>
              <div className="space-y-3">
                <V2LaunchSummary
                  v={{
                    pairSymbol, pairDecimals, native, taxBps,
                    baseDestLabel: destLabel(baseDest), taxDestLabel: destLabel(taxDest),
                    stealthMinutes, whitelistCount, creationFee, firstBuy: firstBuyRaw, slippageBps,
                    tokensOut: preview?.tokensOut ?? 0n,
                    ethBalance: ethBalance.data?.value, pairBalance,
                    nativeLabel: chainConfig.nativeCurrencyLabel,
                  }}
                />

                {blockers.length > 0 && (
                  <ul className="space-y-1">
                    {blockers.map((m) => (
                      <li key={m} className={`text-sm break-words ${/^(Launch cooldown|Checking|Loading)/.test(m) ? "text-gold-lite" : "text-red-400"}`}>{m}</li>
                    ))}
                  </ul>
                )}
                {!sender && <p className="text-muted text-sm">Connect your wallet to launch.</p>}
                {needsApproval && blockers.length === 0 && <p className="text-muted text-sm">Approve {pairSymbol} for the first buy, then launch.</p>}
                {prepError && <p className="text-red-400 text-sm">{prepError}</p>}
                {tx.error && <p className="text-red-400 text-sm">{tx.error}</p>}
                {launchError && <p className="text-red-400 text-sm break-words">{launchError}</p>}
                {notice && (
                  <p className="text-red-400 text-sm break-words">
                    {notice.message}{" "}
                    <a href={`${chainConfig.explorerUrl}/tx/${notice.hash}`} target="_blank" rel="noreferrer" className="underline text-ignite">
                      View transaction
                    </a>
                  </p>
                )}

                {!submittedHash ? (
                  <div className="pt-1 [&>button]:w-full">
                    <Button variant="ignite" onClick={handleCreate} disabled={!canLaunch}>
                      {isPreparing
                        ? "Uploading images…"
                        : tx.step === "Launching"
                          ? "Confirm in wallet…"
                          : launching
                            ? "Checking…"
                            : // The factory's one-launch-per-hour rule, on the button itself so a greyed button says why.
                              cooldownEndsAt !== null && cooldownEndsAt > now
                              ? `Next launch in ${Math.ceil((cooldownEndsAt - now) / 60)} min`
                              : "Launch token"}
                    </Button>
                  </div>
                ) : (
                  <div className="text-sm space-y-1">
                    <p className="text-muted">
                      {!launchedToken && !notice && "Launching…"}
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
          openHref={withLaunchedTx(tokenHref(chainConfig.slug, launchedToken, subdomain), submittedHash)}
          name={snapshot.name}
          symbol={snapshot.symbol}
          metadataStatus={metaStatus === "done" ? "saved" : metaStatus === "failed" ? "failed" : "saving"}
          // V2 saves the banner and extra links from the launch transaction itself (see handleCreate): nothing to sign.
          onSaveExtras={undefined}
        />
      )}
    </PageChrome>
  );
}
