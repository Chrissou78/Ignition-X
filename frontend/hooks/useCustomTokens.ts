"use client";

import { useState, useEffect, useCallback } from "react";
import { TokenListEntry } from "@/hooks/useTokenList";

function storageKey(chainSlug: string) {
  return `customTokens:${chainSlug}`;
}

// Persists user-added (pasted-address) tokens in localStorage, scoped per chain,
// so they survive reloads and don't need to be re-resolved on every visit.
export function useCustomTokens(chainSlug: string | undefined) {
  const [customTokens, setCustomTokens] = useState<TokenListEntry[]>([]);

  useEffect(() => {
    if (!chainSlug) {
      setCustomTokens([]);
      return;
    }
    try {
      const raw = localStorage.getItem(storageKey(chainSlug));
      setCustomTokens(raw ? JSON.parse(raw) : []);
    } catch {
      setCustomTokens([]);
    }
  }, [chainSlug]);

  const addCustomToken = useCallback(
    (token: TokenListEntry) => {
        if (!chainSlug) return;
        // Defensive re-sanitization: only ever persist the canonical fields, regardless
        // of what extra properties the caller's object happens to carry.
        const clean: TokenListEntry = {
        address: token.address,
        symbol: token.symbol,
        name: token.name,
        decimals: token.decimals,
        logoURI: token.logoURI,
        isNative: token.isNative,
        isCustom: token.isCustom,
        };
        setCustomTokens((prev) => {
        if (prev.some((t) => t.address.toLowerCase() === clean.address.toLowerCase())) return prev;
        const next = [...prev, clean];
        try {
            localStorage.setItem(storageKey(chainSlug), JSON.stringify(next));
        } catch (err) {
            // Log instead of failing silently — a swallowed error here is exactly
            // what caused the "token disappears on refresh" bug.
            console.error("Failed to persist custom token to localStorage:", err);
        }
        return next;
        });
    },
    [chainSlug]
  );

  const removeCustomToken = useCallback(
    (address: string) => {
      if (!chainSlug) return;
      setCustomTokens((prev) => {
        const next = prev.filter((t) => t.address.toLowerCase() !== address.toLowerCase());
        try {
          localStorage.setItem(storageKey(chainSlug), JSON.stringify(next));
        } catch {}
        return next;
      });
    },
    [chainSlug]
  );

  return { customTokens, addCustomToken, removeCustomToken };
}
