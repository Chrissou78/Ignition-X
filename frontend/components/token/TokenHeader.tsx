"use client";

import { useState } from "react";
import { ChainBadge } from "@/components/ChainBadge";

interface Metadata {
  description: string | null;
  logo_url: string | null;
  banner_url: string | null;
  website_url: string | null;
  twitter_url: string | null;
  telegram_url: string | null;
  discord_url: string | null;
  farcaster_url?: string | null; // optional: absent for pre-v4 tokens with no on-chain socials
}

export function TokenHeader({
  name,
  symbol,
  tokenAddress,
  chainName,
  price,
  metadata,
  metadataLoading = false,
}: {
  name: string;
  symbol: string;
  tokenAddress: string;
  chainName: string;
  price: number | null;
  metadata: Metadata | null;
  metadataLoading?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(tokenAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const socials = [
    { url: metadata?.website_url, label: "Website" },
    { url: metadata?.twitter_url, label: "X" },
    { url: metadata?.telegram_url, label: "Telegram" },
    { url: metadata?.discord_url, label: "Discord" },
    { url: metadata?.farcaster_url, label: "Farcaster" },
  ]; // no longer filtered — every slot always renders, disabled if empty

  return (
    <div
      className="mb-8 rounded-panel border border-line overflow-hidden relative"
      style={
        metadata?.banner_url
          ? {
              backgroundImage: `linear-gradient(rgba(10,20,12,0.75), rgba(10,20,12,0.9)), url(${metadata.banner_url})`,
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

        <div className="flex items-start gap-4 mb-4">
          <div className="w-16 h-16 rounded-full border-2 border-green shadow-greenGlow bg-bg/70 flex-shrink-0 overflow-hidden flex items-center justify-center">
            {metadataLoading ? (
              <div className="w-full h-full animate-pulse bg-bg-2" />
            ) : metadata?.logo_url ? (
              <img src={metadata.logo_url} alt={name} className="w-full h-full object-cover" />
            ) : (
              <span className="text-2xl font-display font-bold text-green">{symbol.charAt(0)}</span>
            )}
          </div>

          <div>
            <h1 className="font-display font-black uppercase text-3xl md:text-4xl mb-1 flex items-center gap-3 flex-wrap">
              {name} <span className="text-green normal-case">${symbol}</span>
              <span className="inline-flex items-center gap-1 text-[11px] font-bold normal-case tracking-wide text-gold border border-gold/45 bg-gold/[0.07] rounded-full px-2.5 py-1">
                🔒 LP Locked
              </span>
            </h1>
            {price !== null && (
              <p className="font-mono text-lg text-green-lite">{price.toFixed(8)} ETH</p>
            )}
          </div>
        </div>

        {metadataLoading ? (
          <div className="h-4 w-2/3 max-w-2xl rounded bg-bg-2 animate-pulse mb-4" />
        ) : (
          metadata?.description && (
            <p className="text-sm text-cream/90 mb-4 max-w-2xl">{metadata.description}</p>
          )
        )}

        <div className="flex items-center gap-3 flex-wrap">
          <div
            onClick={handleCopy}
            className="inline-flex items-center gap-3 max-w-md bg-bg/70 border border-line rounded-full pl-4 pr-1.5 py-1.5 cursor-pointer transition-colors hover:border-green"
          >
            <span className="text-xs font-bold tracking-wide text-green">CA</span>
            <code className="font-mono text-sm text-cream flex-1 truncate">{tokenAddress}</code>
            <button
              className={`text-xs font-bold rounded-full px-3 py-1.5 transition-colors ${
                copied ? "bg-green-lite text-[#08160b]" : "bg-grad-green text-[#04160C]"
              }`}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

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
                    href={s.url}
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
        </div>
      </div>
    </div>
  );
}
