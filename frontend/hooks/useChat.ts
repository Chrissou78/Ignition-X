import { useEffect, useState, useCallback } from "react";
import { supabase } from "@/lib/supabase";

export interface ChatMessage {
  id: number;
  sender_address: string;
  message: string;
  created_at: string;
}

export function useChat(chainSlug: string, tokenAddress: string) {
  const [chainId, setChainId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.from("chains").select("id").eq("slug", chainSlug).single().then(({ data }) => {
      setChainId(data?.id ?? null);
    });
  }, [chainSlug]);

  useEffect(() => {
    if (!chainId) return;
    let active = true;

    supabase
      .from("chat_messages")
      .select("id, sender_address, message, created_at")
      .eq("chain_id", chainId)
      .eq("token_address", tokenAddress.toLowerCase())
      .order("created_at", { ascending: true })
      .limit(200)
      .then(({ data }) => {
        if (active) {
          setMessages(data ?? []);
          setLoading(false);
        }
      });

    const channel = supabase
      .channel(`chat-${chainId}-${tokenAddress.toLowerCase()}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "chat_messages", filter: `token_address=eq.${tokenAddress.toLowerCase()}` },
        (payload) => setMessages((prev) => [...prev, payload.new as ChatMessage])
      )
      .subscribe();

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [chainId, tokenAddress]);

  const sendMessage = useCallback(
    async (senderAddress: string, message: string) => {
      if (!chainId || !message.trim()) return;
      await supabase.from("chat_messages").insert({
        chain_id: chainId,
        token_address: tokenAddress.toLowerCase(),
        sender_address: senderAddress,
        message: message.trim().slice(0, 500),
      });
    },
    [chainId, tokenAddress]
  );

  return { messages, loading, sendMessage };
}
