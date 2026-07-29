"use client";

import { useState } from "react";
import { useAccount, useSwitchChain } from "wagmi";
import { Lock, Copy, Check, BadgeCheck, Wallet } from "lucide-react";
import { ChainBadge } from "@/components/ChainBadge";
import { formatTokenAmount, withProtocol } from "@/lib/format";
import { parseExtraSocials, platformLabel } from "@/lib/socialPlatforms";

// EIP-747 (wallet_watchAsset) — supported by MetaMask and most other
// injected wallets, not just MetaMask specifically, but that's the request
// this button is built to satisfy.
async function addTokenToWallet(params: { address: string; symbol: string; decimals: number; image?: string }) {
  const ethereum = (window as any).ethereum;
  if (!ethereum?.request) {
    throw new Error("No wallet extension detected.");
  }
  await ethereum.request({
    method: "wallet_watchAsset",
    params: {
      type: "ERC20",
      options: {
        address: params.address,
        symbol: params.symbol.slice(0, 11), // wallet_watchAsset commonly caps symbol length
        decimals: params.decimals,
        image: params.image,
      },
    },
  });
}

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

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function TokenHeader({
  name,
  symbol,
  tokenAddress,
  chainId,
  chainName,
  timestamp,
  price,
  change24h,
  circulatingSupply,
  metadata,
  metadataLoading = false,
  dexPaid = false,
  decimals = 18,
}: {
  name: string;
  symbol: string;
  tokenAddress: string;
  chainId: number;
  chainName: string;
  timestamp: string;
  price: number | null;
  change24h: number | null;
  circulatingSupply?: bigint;
  metadata: Metadata | null;
  metadataLoading?: boolean;
  dexPaid?: boolean;
  decimals?: number;
}) {
  const [copied, setCopied] = useState(false);
  const [addedToWallet, setAddedToWallet] = useState(false);
  const [addToWalletError, setAddToWalletError] = useState<string | null>(null);
  const { chainId: connectedChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();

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
      await addTokenToWallet({
        address: tokenAddress,
        symbol,
        decimals,
        image: metadata?.logo_url ? withProtocol(metadata.logo_url) : undefined,
      });
      setAddedToWallet(true);
      setTimeout(() => setAddedToWallet(false), 2000);
    } catch (e: any) {
      setAddToWalletError(e?.message ?? "Couldn't add token to wallet.");
    }
  };

  const socials = [
    { url: metadata?.website_url, label: "Website" },
    { url: metadata?.twitter_url, label: "X" },
    { url: metadata?.telegram_url, label: "Telegram" },
    { url: metadata?.discord_url, label: "Discord" },
    { url: metadata?.farcaster_url, label: "Farcaster" },
  ]; // no longer filtered — every slot always renders, disabled if empty

  // Unlike the fixed slots above, these are opt-in per token — only render
  // the ones actually filled in rather than showing empty placeholders for
  // every platform the picker offers.
  const extraSocials = parseExtraSocials(metadata?.extra_socials);

  const up = change24h != null && change24h >= 0;

  return (
    <div
      className="mb-6 rounded-panel border border-line overflow-hidden relative"
      style={
        metadata?.banner_url
          ? {
              backgroundImage: `linear-gradient(rgba(10,20,12,0.75), rgba(10,20,12,0.9)), url(${withProtocol(metadata.banner_url)})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }
          : undefined
      }
    >
      <div className="p-6">
        <div className="mb-4">
          <ChainBadge chainName={chainName} />
        </div>

        {/* Hero row — mirrors the mockup's .thero .row: identity left, price right */}
        <div className="flex items-center gap-4 flex-wrap mb-4">
          <div className="w-[70px] h-[70px] rounded-2xl border-2 border-green shadow-greenGlow bg-bg/70 flex-shrink-0 overflow-hidden flex items-center justify-center">
            {metadataLoading ? (
              <div className="w-full h-full animate-pulse bg-bg-2" />
            ) : metadata?.logo_url ? (
              <img src={withProtocol(metadata.logo_url)} alt={name} className="w-full h-full object-cover" />
            ) : (
              <span className="text-3xl font-display font-bold text-green">{symbol.charAt(0)}</span>
            )}
          </div>

          <div className="min-w-0">
            <div className="font-display font-black text-2xl md:text-3xl flex items-center gap-2.5 flex-wrap">
              {name}
              <span className="inline-flex items-center gap-1 text-[11px] font-bold tracking-wide text-gold border border-gold/45 bg-gold/[0.07] rounded-full px-2.5 py-1">
                <Lock size={11} /> LP Locked
              </span>
            </div>
            <div className="flex items-center gap-2 text-[13.5px] font-mono text-muted mt-1 flex-wrap">
              <span className="text-green font-bold">${symbol}</span>
              <span>·</span>
              <button onClick={handleCopy} className="hover:text-green transition-colors inline-flex items-center gap-1" title="Copy contract address">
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
              <span>age {timeAgo(timestamp)}</span>
              <span>·</span>
              <button
                onClick={handleAddToWallet}
                className="hover:text-green transition-colors inline-flex items-center gap-1"
                title="Add token to wallet"
              >
                {addedToWallet ? (
                  <>
                    <Check size={12} /> added
                  </>
                ) : (
                  <>
                    <Wallet size={12} /> add to wallet
                  </>
                )}
              </button>
            </div>
            {addToWalletError && <p className="text-red-400 text-xs mt-1">{addToWalletError}</p>}
          </div>

          <div className="ml-auto text-right">
            {dexPaid && (
              <div className="mb-1 flex justify-end">
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-green border border-green/45 bg-green/[0.08] rounded-full px-2.5 py-1"
                  title="Enhanced Token Info has been paid for on Dexscreener"
                >
                  <BadgeCheck size={12} /> Dex Paid
                </span>
              </div>
            )}
            {price !== null && <div className="text-3xl font-bold font-mono">{price < 0.001 ? price.toExponential(3) : price.toFixed(6)} ETH</div>}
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
                    className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-1.5 text-muted hover:text-green hover:border-green transition-colors"
                  >
                    {s.label}
                  </a>
                ) : (
                  <span
                    key={s.label}
                    className="text-xs font-bold uppercase tracking-wide border border-line/40 rounded-full px-3 py-1.5 text-muted/30 cursor-not-allowed select-none"
                  >
                    {s.label}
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
                className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-1.5 text-muted hover:text-green hover:border-green transition-colors"
              >
                {platformLabel(s.platform)}
              </a>
            ))}
        </div>
      </div>
    </div>
  );
}
