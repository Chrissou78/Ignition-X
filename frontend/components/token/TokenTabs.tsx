"use client";
import { useState } from "react";
import { ChainUiConfig } from "@/config/chains";
import { TradesTable } from "@/components/token/TradesTable";
import { HoldersList } from "@/components/token/HoldersList";
import { ChatPanel } from "@/components/token/ChatPanel";
import { BurnHistoryList } from "@/components/token/BurnHistoryList";

type Tab = "trades" | "holders" | "chat" | "burns";

export function TokenTabs({
  chain,
  launchId,
  tokenAddress,
  swaps,
  projectTokenIsToken0,
}: {
  chain: ChainUiConfig;
  launchId: number | undefined;
  tokenAddress: string;
  swaps: any[];
  projectTokenIsToken0: boolean;
}) {
  const [tab, setTab] = useState<Tab>("trades");
  const tabs: { key: Tab; label: string }[] = [
    { key: "trades", label: "Trades" },
    { key: "holders", label: "Holders" },
    { key: "chat", label: "Chat" },
    { key: "burns", label: "Burns" },
  ];

  return (
    <div>
      <div className="flex gap-2 mb-4 border-b border-line">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-bold uppercase tracking-wide transition-colors ${
              tab === t.key ? "text-gold border-b-2 border-gold" : "text-muted hover:text-cream"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "trades" && <TradesTable swaps={swaps} projectTokenIsToken0={projectTokenIsToken0} chain={chain} />}
      {tab === "holders" && <HoldersList chain={chain} launchId={launchId} projectTokenIsToken0={projectTokenIsToken0} />}
      {tab === "chat" && <ChatPanel chain={chain} tokenAddress={tokenAddress} />}
      {tab === "burns" && <BurnHistoryList chain={chain} launchId={launchId} />}
    </div>
  );
}
