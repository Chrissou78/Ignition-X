"use client";
import { useState } from "react";
import { useAccount } from "wagmi";
import { useChat } from "@/hooks/useChat";
import { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";

function shortenAddress(addr: string | null | undefined) {
  return addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "—";
}

export function ChatPanel({ chain, tokenAddress }: { chain: ChainUiConfig; tokenAddress: string }) {
  const { address, isConnected } = useAccount();
  const { messages, loading, sendMessage } = useChat(chain.slug, tokenAddress);
  const [draft, setDraft] = useState("");

  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSend = async () => {
    if (!address || !draft.trim() || sending) return;
    setSending(true);
    setError(null);
    const failure = await sendMessage(address, draft);
    setSending(false);
    // Keep the draft when it was not sent so nothing typed is lost.
    if (failure) setError(failure);
    else setDraft("");
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel flex flex-col h-[420px]">
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {loading && (
          <div className="space-y-3">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        )}
        {!loading && messages.length === 0 && <p className="text-muted text-sm">No messages yet. Say hi.</p>}
        {messages.map((m) => (
          <div key={m.id} className="text-sm">
            <span className="font-mono text-xs text-ignite-lite">{shortenAddress(m.sender_address)}</span>
            <span className="text-cream ml-2">{m.message}</span>
          </div>
        ))}
      </div>
      {error && <p role="alert" className="px-4 pb-2 text-sm text-red-400">{error}</p>}
      <div className="border-t border-line p-3 flex gap-2">
        <input
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (error) setError(null); }}
          onKeyDown={(e) => e.key === "Enter" && handleSend()}
          disabled={!isConnected}
          placeholder={isConnected ? "Type a message…" : "Connect wallet to chat"}
          maxLength={500}
          className="flex-1 bg-bg/70 border border-line rounded-full px-4 py-2 text-sm outline-none focus:border-silver"
        />
        <Button onClick={handleSend} variant="green" disabled={!isConnected || !draft.trim() || sending}>Send</Button>
      </div>
    </div>
  );
}
