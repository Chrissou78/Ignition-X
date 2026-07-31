"use client";

import { useState, useEffect, useCallback } from "react";
import type { Token } from "@lifi/types";

function storageKey(chainId: number) {
  return `lifiCustomTokens:${chainId}`;
}

// EVM addresses are hex/case-insensitive; Solana (base58) and Sui (case-
// sensitive by convention) are not — same rule useLifiTokenList's
// balanceKey() applies, duplicated here rather than imported to avoid a
// circular import between the two hooks.
function tokenKey(address: string): string {
  return address.startsWith("0x") ? address.toLowerCase() : address;
}

// Persists user-pinned (searched-by-address, not in LI.FI's curated
// major/stable/native list) tokens per LI.FI chain id, so a token someone
// specifically looked up sticks around in the default picker across visits
// instead of only being reachable by re-searching every time.
export function useLifiCustomTokens(chainId: number | undefined) {
  const [customTokens, setCustomTokens] = useState<Token[]>([]);

  useEffect(() => {
    if (!chainId) {
      setCustomTokens([]);
      return;
    }
    try {
      const raw = localStorage.getItem(storageKey(chainId));
      setCustomTokens(raw ? JSON.parse(raw) : []);
    } catch {
      setCustomTokens([]);
    }
  }, [chainId]);

  const pinToken = useCallback(
    (token: Token) => {
      if (!chainId) return;
      setCustomTokens((prev) => {
        if (prev.some((t) => tokenKey(t.address) === tokenKey(token.address))) return prev;
        const next = [...prev, token];
        try {
          localStorage.setItem(storageKey(chainId), JSON.stringify(next));
        } catch (err) {
          console.error("Failed to persist pinned LI.FI token to localStorage:", err);
        }
        return next;
      });
    },
    [chainId]
  );

  const unpinToken = useCallback(
    (address: string) => {
      if (!chainId) return;
      setCustomTokens((prev) => {
        const next = prev.filter((t) => tokenKey(t.address) !== tokenKey(address));
        try {
          localStorage.setItem(storageKey(chainId), JSON.stringify(next));
        } catch {}
        return next;
      });
    },
    [chainId]
  );

  return { customTokens, pinToken, unpinToken };
}
