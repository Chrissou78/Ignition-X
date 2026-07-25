"use client";

import { useState } from "react";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { BridgePanel } from "@/components/bridge/BridgePanel";
import { MoonPayBuyPanel } from "@/components/bridge/MoonPayBuyPanel";
import { chains } from "@/config/chains";

const DEFAULT_CHAIN_SLUG = chains[0]?.slug ?? "robinhood";

type Tab = "bridge" | "buy";

export default function BridgePage() {
  const [tab, setTab] = useState<Tab>("bridge");
  // Bumped whenever "Continue to bridge" hands off a chain, forcing
  // BridgePanel to remount with that chain as its initial selection —
  // it owns that state internally, so a prop change alone wouldn't apply
  // after first mount.
  const [handoffChainId, setHandoffChainId] = useState<number | undefined>(undefined);
  const [bridgeKey, setBridgeKey] = useState(0);

  function handleContinueToBridge(chainId: number) {
    setHandoffChainId(chainId);
    setBridgeKey((k) => k + 1);
    setTab("bridge");
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={DEFAULT_CHAIN_SLUG} />

      <main className="max-w-6xl mx-auto px-4 pt-32 pb-16">
        <div className="mb-8 text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Cross-chain · via Across</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl mb-3">
            Bridge <span className="text-green">Robinhood Chain</span>
          </h1>
          <p className="text-muted max-w-lg mx-auto">
            Move ETH, USDC, or USDG between Robinhood Chain and Ethereum, Arbitrum, Base, and more — funds settle in seconds via Across, in either direction. No crypto yet? Buy some with a card first.
          </p>
        </div>

        <div className="flex justify-center gap-2 mb-6">
          <button
            onClick={() => setTab("bridge")}
            className={`px-4 py-1.5 rounded-full text-sm font-bold border transition-colors ${
              tab === "bridge" ? "border-green text-green-lite bg-green/10" : "border-line text-muted hover:border-green/50"
            }`}
          >
            Bridge
          </button>
          <button
            onClick={() => setTab("buy")}
            className={`px-4 py-1.5 rounded-full text-sm font-bold border transition-colors ${
              tab === "buy" ? "border-green text-green-lite bg-green/10" : "border-line text-muted hover:border-green/50"
            }`}
          >
            Buy with card
          </button>
        </div>

        {tab === "bridge" ? (
          <BridgePanel key={bridgeKey} initialExternalChainId={handoffChainId} />
        ) : (
          <MoonPayBuyPanel onContinueToBridge={handleContinueToBridge} />
        )}

        <p className="text-xs text-muted text-center mt-6 max-w-md mx-auto">
          Bridging USDC in lands as USDG on Robinhood Chain. Bridging USDG out returns as USDC on the destination chain.
        </p>
      </main>
    </PageChrome>
  );
}
