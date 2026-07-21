"use client";

import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { BridgePanel } from "@/components/bridge/BridgePanel";
import { chains } from "@/config/chains";

const DEFAULT_CHAIN_SLUG = chains[0]?.slug ?? "robinhood";

export default function BridgePage() {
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
            Move ETH, USDC, or USDG between Robinhood Chain and Ethereum, Arbitrum, Base, and more — funds settle in seconds via Across, in either direction.
          </p>
        </div>

        <BridgePanel />

        <p className="text-xs text-muted text-center mt-6 max-w-md mx-auto">
          Bridging USDC in lands as USDG on Robinhood Chain. Bridging USDG out returns as USDC on the destination chain.
        </p>
      </main>
    </PageChrome>
  );
}
