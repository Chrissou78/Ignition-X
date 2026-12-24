import { useEffect, useState, useCallback } from "react";
import { useSignMessage } from "wagmi";
import { supabase } from "@/lib/supabase";
import { buildChatSessionMessage, CHAT_SESSION_MAX_MS, type ChatSession } from "@/lib/chatSession";

// One signed session per wallet is remembered in this browser; a new one is asked for when it has under an hour left.
const SESSION_MIN_REMAINING_MS = 60 * 60 * 1000;
const sessionKey = (wallet: string) => `ignitionx-chat-session:${wallet.toLowerCase()}`;

function loadSession(wallet: string): ChatSession | null {
  try {
    const raw = window.localStorage.getItem(sessionKey(wallet));
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (typeof s?.expires !== "number" || typeof s?.signature !== "string") return null;
    return s.expires - Date.now() > SESSION_MIN_REMAINING_MS ? (s as ChatSession) : null;
  } catch {
    return null;
  }
}

function storeSession(wallet: string, session: ChatSession) {
  try {
    window.localStorage.setItem(sessionKey(wallet), JSON.stringify(session));
  } catch {
    // Storage blocked: the wallet is asked again next time.
  }
}

function clearSession(wallet: string) {
  try {
    window.localStorage.removeItem(sessionKey(wallet));
  } catch {
    // Nothing to clear.
  }
}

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
        // Realtime allows one filter, so the token address filters here and the chain is checked in the handler: the
        // same token address can exist on two chains.
        (payload) => {
          if ((payload.new as { chain_id?: number }).chain_id !== chainId) return;
          setMessages((prev) => [...prev, payload.new as ChatMessage]);
        }
      )
      .subscribe();

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [chainId, tokenAddress]);

  const { signMessageAsync } = useSignMessage();

  /** Posts through /api/chat/send, which only posts as the wallet that signed. Resolves to null on success or a
   *  plain error message to show; it never rejects. */
  const sendMessage = useCallback(
    async (senderAddress: string, message: string): Promise<string | null> => {
      const text = message.trim().slice(0, 500);
      if (!chainId || !text) return null;

      const post = async (session: ChatSession) => {
        const res = await fetch("/api/chat/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chainId, tokenAddress: tokenAddress.toLowerCase(), wallet: senderAddress, message: text, session }),
        });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, error: typeof data?.error === "string" ? data.error : "" };
      };

      const signNewSession = async (): Promise<ChatSession | string> => {
        const expires = Date.now() + CHAT_SESSION_MAX_MS;
        try {
          const signature = await signMessageAsync({ message: buildChatSessionMessage(senderAddress, expires) });
          const session = { expires, signature };
          storeSession(senderAddress, session);
          return session;
        } catch {
          return "Message not sent: sign the request in your wallet to chat.";
        }
      };

      try {
        let stored = true;
        let session: ChatSession | string | null = loadSession(senderAddress);
        if (!session) {
          stored = false;
          session = await signNewSession();
        }
        if (typeof session === "string") return session;

        let result = await post(session);
        // The server did not accept a remembered session (a wallet that changed, say): sign a fresh one once.
        if (!result.ok && result.status === 401 && stored) {
          clearSession(senderAddress);
          session = await signNewSession();
          if (typeof session === "string") return session;
          result = await post(session);
        }
        if (result.ok) return null;
        if (result.status === 429) return result.error || "Slow down, you are sending too fast.";
        return result.error || "Message not sent. Try again.";
      } catch {
        return "Message not sent. Check your connection and try again.";
      }
    },
    [chainId, tokenAddress, signMessageAsync]
  );

  return { messages, loading, sendMessage };
}
