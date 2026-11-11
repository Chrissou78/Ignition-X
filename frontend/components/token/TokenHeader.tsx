"use client";

import { useState } from "react";
import Image from "next/image";
import { useAccount, useSwitchChain, useWatchAsset } from "wagmi";
import { Lock, Copy, Check, BadgeCheck, Globe, Link2, LineChart } from "lucide-react";
import { FeeModePill, CtoTag } from "@/components/FeeModePill";
import type { FeeMode } from "@/lib/feeModePill";
import { ChainBadge } from "@/components/ChainBadge";
import { getChainConfigByChainId } from "@/config/chains";
import { TimeAgo } from "@/components/TimeAgo";
import { formatTokenAmount, withProtocol } from "@/lib/format";
import { parseExtraSocials, platformLabel } from "@/lib/socialPlatforms";
import { XIcon, TelegramIcon, DiscordIcon, MetaMaskIcon } from "@/components/icons/BrandIcons";
import { CustomSocialIcon } from "@/components/icons/CustomSocialIcons";
import { PlatformIcon } from "@/components/icons/PlatformIcons";
import { TaxBadge, V2Badge, WhitelistBadge } from "@/components/v2/V2Badge";

interface Metadata {
  description: string | null;
  logo_url: string | null;
  banner_url: string | null;
  website_url: string | null;
  twitter_url: string | null;
  telegram_url: string | null;
  discord_url: string | null;
  farcaster_url?: string | null; // optional: absent for pre-v4 tokens with no on-chain socials
  extra_socials?: unknown; // raw JSONB from launch_metadata — off-chain only
}

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function TokenHeader({
  name,
  symbol,
  tokenAddress,
  chainId,
  chainName,
  timestamp,
  price,
  priceUsd,
  change24h,
  circulatingSupply,
  metadata,
  metadataLoading = false,
  dexPaid = false,
  feeMode,
  ctoAt,
  ctoReason,
  dexUrl,
  moontok,
  decimals = 18,
  v2,
}: {
  name: string;
  symbol: string;
  tokenAddress: string;
  chainId: number;
  chainName: string;
  timestamp: string;
  price: number | null;
  priceUsd: number | null;
  change24h: number | null;
  circulatingSupply?: bigint;
  metadata: Metadata | null;
  metadataLoading?: boolean;
  dexPaid?: boolean;
  /** Where this token's LP fees go, and its community takeover if it had one.
   *  Shown beside Dex Paid so the three facts read as one set. */
  feeMode?: FeeMode | null;
  ctoAt?: string | null;
  ctoReason?: string | null;
  /** Dexscreener page for this token. Only linked here, not on the cards —
   *  TokenCard and TopIgnitor wrap the whole card in an anchor, and an
   *  anchor inside an anchor is invalid and makes the click ambiguous. */
  dexUrl?: string | null;
  moontok?: { listed: boolean; pair: string | null; url: string | null };
  decimals?: number;
  /** Set for an Ignition X V2 launch: the V2 and pair badges, and the price in the pair's own unit when the
   *  pair is not ETH (the `price` line above it stays in ETH, as on every other token). */
  v2?: { pairSymbol: string; pricePair: number | null; ethSourceLabel?: string | null; creatorTaxBps?: number; whitelistCount?: number };
}) {
  const nativeLabel = getChainConfigByChainId(chainId)?.nativeCurrencyLabel ?? "ETH";
  const [copied, setCopied] = useState(false);
  const [addedToWallet, setAddedToWallet] = useState(false);
  const [addToWalletError, setAddToWalletError] = useState<string | null>(null);
  const { chainId: connectedChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { watchAssetAsync } = useWatchAsset();

  const handleCopy = async () => {
    await navigator.clipboard.writeText(tokenAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleAddToWallet = async () => {
    setAddToWalletError(null);
    try {
      // wallet_watchAsset acts on whichever network the wallet is currently
      // connected to — it has no chainId param of its own. If the wallet's
      // sitting on a different network (e.g. Ethereum mainnet, MetaMask's
      // default), it correctly reports "contract does not exist" since the
      // token genuinely isn't there. Force the switch first.
      if (connectedChainId !== chainId) {
        await switchChainAsync({ chainId });
      }
      // wagmi's watchAsset (not a raw window.ethereum.request call) — it
      // resolves the request through the SAME connector client RainbowKit
      // actually connected, so it can never target a different wallet than
      // the one that just switched chains. window.ethereum alone can point
      // to a different injected extension entirely when more than one is
      // installed, which was the real bug: the switch would succeed on the
      // right wallet while the watchAsset call silently hit a different,
      // still-on-mainnet provider.
      await watchAssetAsync({
        type: "ERC20",
        options: {
          address: tokenAddress,
          symbol: symbol.slice(0, 11), // wallet_watchAsset commonly caps symbol length
          decimals,
          image: metadata?.logo_url ? withProtocol(metadata.logo_url) : undefined,
        },
      });
      setAddedToWallet(true);
      setTimeout(() => setAddedToWallet(false), 2000);
    } catch (e: any) {
      setAddToWalletError(e?.message ?? "Couldn't add token to wallet.");
    }
  };

  const socials = [
    { url: metadata?.website_url, label: "Website", icon: <Globe size={14} /> },
    { url: metadata?.twitter_url, label: "X", icon: <XIcon size={13} /> },
    { url: metadata?.telegram_url, label: "Telegram", icon: <TelegramIcon size={14} /> },
    { url: metadata?.discord_url, label: "Discord", icon: <DiscordIcon size={14} /> },
    { url: metadata?.farcaster_url, label: "Farcaster", icon: <Link2 size={14} /> },
  ]; // no longer filtered — every slot always renders, disabled if empty

  // Unlike the fixed slots above, these are opt-in per token — only render
  // the ones actually filled in rather than showing empty placeholders for
  // every platform the picker offers.
  const extraSocials = parseExtraSocials(metadata?.extra_socials);

  const up = change24h != null && change24h >= 0;

  return (
    <div className="mb-6 rounded-panel border border-line overflow-hidden relative">
      {/* Was a CSS background-image, which the image optimizer cannot touch —
          the browser fetched it from the IPFS gateway on every page view. As a
          real <Image fill> it goes through /_next/image like everything else
          and is cached; the gradient that used to be stacked in the same
          background shorthand is now an overlay div above it. */}
      {metadata?.banner_url && (
        <>
          <Image
            src={withProtocol(metadata.banner_url)}
            alt=""
            fill
            sizes="100vw"
            className="object-cover"
            priority
          />
          <div
            className="absolute inset-0"
            style={{ background: "linear-gradient(rgba(10,13,17,0.75), rgba(10,13,17,0.9))" }}
          />
        </>
      )}
      {/* relative, so the content stacks above the banner and its gradient.
          This replaces a -z-10 on the image, which did not work: the wrapper is
          `relative` with no z-index and therefore creates no stacking context,
          so a negative z-index escaped past it entirely and put the banner
          behind PageChrome's full-page bg-board/bg-grain layers — loaded,
          sized, and invisible. Raising the content is the fix; pushing the
          image down was never going to be. */}
      <div className="relative p-6">
        <div className="mb-4">
          <ChainBadge chainName={chainName} />
        </div>

        {/* Hero row — mirrors the mockup's .thero .row: identity left, price right */}
        <div className="flex items-center gap-4 flex-wrap mb-4">
          <div className="w-[70px] h-[70px] rounded-2xl border-2 border-silver/60 shadow-goldGlow bg-bg/70 flex-shrink-0 overflow-hidden flex items-center justify-center">
            {metadataLoading ? (
              <div className="w-full h-full animate-pulse bg-bg-2" />
            ) : metadata?.logo_url ? (
              <Image
                src={withProtocol(metadata.logo_url)}
                alt={name}
                width={70}
                height={70}
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="text-3xl font-display font-bold text-ignite">{symbol.charAt(0)}</span>
            )}
          </div>

          <div className="min-w-0">
            <div className="font-display font-black text-2xl md:text-3xl flex items-center gap-2.5 flex-wrap">
              {name}
              <span className="inline-flex items-center gap-1 text-[11px] font-bold tracking-wide text-gold border border-gold/45 bg-gold/[0.07] rounded-full px-2.5 py-1">
                <Lock size={11} /> LP Locked
              </span>
              {v2 && <V2Badge pairSymbol={v2.pairSymbol} />}
              {v2 && <TaxBadge bps={v2.creatorTaxBps ?? 0} />}
              {v2 && <WhitelistBadge count={v2.whitelistCount ?? 0} />}
            </div>
            <div className="flex items-center gap-2 text-[13.5px] font-mono text-muted mt-1 flex-wrap">
              <span className="text-ignite font-bold">${symbol}</span>
              <span>·</span>
              <button onClick={handleCopy} className="hover:text-chrome transition-colors inline-flex items-center gap-1" title="Copy contract address">
                {copied ? (
                  <>
                    <Check size={12} /> copied
                  </>
                ) : (
                  <>
                    {shortenAddress(tokenAddress)} <Copy size={12} />
                  </>
                )}
              </button>
              <span>·</span>
              <span>age <TimeAgo iso={timestamp} /></span>
              <span>·</span>
              <button
                onClick={handleAddToWallet}
                className="hover:text-chrome transition-colors inline-flex items-center gap-1"
                title="Add token to MetaMask"
              >
                {addedToWallet ? <Check size={13} /> : <MetaMaskIcon size={13} />}
              </button>
            </div>
            {addToWalletError && <p className="text-red-400 text-xs mt-1">{addToWalletError}</p>}
          </div>

          <div className="ml-auto text-right">
            {(dexPaid || feeMode || ctoAt || moontok?.listed) && (
              <div className="mb-1 flex justify-end gap-1.5">
                {/* Still says the same thing; it now also goes there. The
                    badge is a claim about Dexscreener, so being able to check
                    it on Dexscreener is the point. Falls back to a plain span
                    when there is no URL, which is any chain without a
                    dexscreenerSlug — and such a chain can never be paid
                    anyway, so in practice the badge and the link appear
                    together. */}
                {dexPaid &&
                  (dexUrl ? (
                    <a
                      href={dexUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-ignite border border-ignite/45 bg-ignite/[0.08] rounded-full px-2.5 py-1 hover:border-silver transition-colors"
                      title="Enhanced Token Info has been paid for on Dexscreener — opens dexscreener.com"
                    >
                      <BadgeCheck size={12} /> Dex Paid
                    </a>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-ignite border border-ignite/45 bg-ignite/[0.08] rounded-full px-2.5 py-1"
                      title="Enhanced Token Info has been paid for on Dexscreener"
                    >
                      <BadgeCheck size={12} /> Dex Paid
                    </span>
                  ))}
                <FeeModePill feeMode={feeMode} size="md" />
                <CtoTag ctoAt={ctoAt} ctoReason={ctoReason} size="md" />
                {/* A link, not a verification claim. Being indexed on Moontok
                    is not something the project paid for the way Dex Paid is,
                    so this says where it is listed and takes you there — it
                    does not assert anything about the project. */}
                {moontok?.listed && moontok.url && (
                  <a
                    href={moontok.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-gold-lite border border-gold/45 bg-gold/[0.08] rounded-full px-2.5 py-1 hover:border-gold-lite transition-colors"
                    title={`Charted on Moontok${moontok.pair ? ` as ${moontok.pair}` : ""} — opens moontok.io`}
                  >
                    <LineChart size={12} /> Moontok
                  </a>
                )}
              </div>
            )}
            {priceUsd !== null && (
              <div className="text-3xl font-bold font-mono">
                ${priceUsd < 0.01 ? priceUsd.toExponential(3) : priceUsd.toFixed(priceUsd < 1 ? 6 : 2)}
              </div>
            )}
            {price !== null && (
              <div className={`font-mono text-muted ${priceUsd !== null ? "text-xs" : "text-3xl font-bold text-cream"}`}>
                {price < 0.001 ? price.toExponential(3) : price.toFixed(6)} {nativeLabel}
                {v2?.ethSourceLabel && <span className="text-[10px] text-muted/70"> ({v2.ethSourceLabel})</span>}
              </div>
            )}
            {v2 && v2.pairSymbol !== nativeLabel && v2.pricePair !== null && (
              <div className="font-mono text-muted text-xs">
                {v2.pricePair < 0.001 ? v2.pricePair.toExponential(3) : v2.pricePair.toFixed(6)} {v2.pairSymbol}
                <span className="text-[10px] text-muted/70"> (live pool)</span>
              </div>
            )}
            {change24h != null && (
              <div className={`font-mono font-bold text-base ${up ? "text-green" : "text-down"}`}>
                {up ? "▲" : "▼"} {Math.abs(change24h).toFixed(1)}% (24h)
              </div>
            )}
            {circulatingSupply !== undefined && (
              <div className="text-[11.5px] font-mono text-muted mt-1">
                {formatTokenAmount(circulatingSupply, 18, 0)} <span className="text-muted/70">${symbol} supply</span>
              </div>
            )}
          </div>
        </div>

        {metadataLoading ? (
          <div className="h-4 w-2/3 max-w-2xl rounded bg-bg-2 animate-pulse mb-4" />
        ) : (
          metadata?.description && (
            <p className="text-sm text-cream/90 mb-4 max-w-2xl leading-relaxed">{metadata.description}</p>
          )
        )}

        <div className="flex items-center gap-2 flex-wrap">
          {metadataLoading
            ? socials.map((s) => (
                <span
                  key={s.label}
                  className="h-[30px] w-20 rounded-full bg-bg-2 animate-pulse"
                />
              ))
            : socials.map((s) =>
                s.url ? (
                  <a
                    key={s.label}
                    href={withProtocol(s.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={s.label}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-line text-muted hover:text-chrome hover:border-silver transition-colors"
                  >
                    {s.icon}
                  </a>
                ) : (
                  <span
                    key={s.label}
                    title={s.label}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-line/40 text-muted/30 cursor-not-allowed select-none"
                  >
                    {s.icon}
                  </span>
                )
              )}

          {!metadataLoading &&
            extraSocials.map((s) => (
              <a
                key={`${s.platform}-${s.url}`}
                href={withProtocol(s.url)}
                target="_blank"
                rel="noopener noreferrer"
                title={s.platform === "custom" ? s.label ?? "Link" : platformLabel(s.platform)}
                className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-line text-muted hover:text-chrome hover:border-silver transition-colors"
              >
                {/* Every known platform had the same generic Link2 here, so a
                    TikTok, an Instagram and a Reddit link were three identical
                    chain-link glyphs — decoration rather than information. */}
                {s.platform === "custom" ? (
                  <CustomSocialIcon id={s.icon ?? "link"} size={14} />
                ) : (
                  <PlatformIcon platform={s.platform} size={14} />
                )}
              </a>
            ))}
        </div>
      </div>
    </div>
  );
}
