"use client";

import { useState } from "react";
import { ChainBadge } from "@/components/ChainBadge";

export function TokenHeader({
  name,
  symbol,
  tokenAddress,
  chainName,
  price,
}: {
  name: string;
  symbol: string;
  tokenAddress: string;
  chainName: string;
  price: number | null;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(tokenAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="mb-8">
      <div className="mb-4">
        <ChainBadge chainName={chainName} />
      </div>
      <h1 className="font-display font-black text-3xl md:text-4xl mb-1">
        {name} <span className="text-gold">${symbol}</span>
      </h1>
      {price !== null && (
        <p className="font-mono text-lg text-gold-lite mb-4">
          {price.toFixed(8)} WETH
        </p>
      )}
      <div
        onClick={handleCopy}
        className="inline-flex items-center gap-3 max-w-md bg-bg/70 border border-line rounded-full pl-4 pr-1.5 py-1.5 cursor-pointer transition-colors hover:border-gold"
      >
        <span className="text-xs font-bold tracking-wide text-gold">CA</span>
        <code className="font-mono text-sm text-cream flex-1 truncate">{tokenAddress}</code>
        <button
          className={`text-xs font-bold rounded-full px-3 py-1.5 transition-colors ${
            copied ? "bg-green-lite text-[#08160b]" : "bg-grad-gold text-[#241708]"
          }`}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
