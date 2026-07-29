"use client";

import { useEffect, useState } from "react";
import { getTokens } from "@lifi/sdk";
import { TokenTag, type Token } from "@lifi/types";
import { lifi } from "@/lib/lifi";

// LI.FI's own `tags` filter is AND, not OR — a single request for
// [STABLECOIN, MAJOR_ASSET] returns nothing, since no token carries both
// (confirmed against the live API). Two separate scoped requests, merged
// client-side, is what actually yields "the stablecoins" + "the chain's
// major/native asset" as a combined curated starting list.
function dedupeBySymbol(tokens: Token[]): Token[] {
  const seen = new Set<string>();
  const out: Token[] = [];
  for (const t of tokens) {
    const key = t.symbol.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

const SEARCH_DEBOUNCE_MS = 350;

export function useLifiTokenList(chainId: number | undefined) {
  const [defaultTokens, setDefaultTokens] = useState<Token[]>([]);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Token[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  useEffect(() => {
    if (!chainId) {
      setDefaultTokens([]);
      return;
    }
    let cancelled = false;
    Promise.all([
      getTokens(lifi, { chains: [chainId], tags: [TokenTag.MAJOR_ASSET] }),
      getTokens(lifi, { chains: [chainId], tags: [TokenTag.STABLECOIN] }),
    ])
      .then(([majors, stables]) => {
        if (cancelled) return;
        const combined = [...(majors.tokens[chainId] ?? []), ...(stables.tokens[chainId] ?? [])];
        setDefaultTokens(dedupeBySymbol(combined));
      })
      .catch(() => {
        if (!cancelled) setDefaultTokens([]);
      });
    return () => {
      cancelled = true;
    };
  }, [chainId]);

  useEffect(() => {
    const q = search.trim();
    if (!chainId || q.length < 2) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }
    let cancelled = false;
    setIsSearching(true);
    const timer = setTimeout(() => {
      getTokens(lifi, { chains: [chainId], search: q })
        .then((res) => {
          if (cancelled) return;
          const qLower = q.toLowerCase();
          // LI.FI's search results aren't relevance-ranked and include a lot
          // of unverified/no-logo noise (confirmed against the live API —
          // a plain "pepe" search surfaces dozens of look-alikes ahead of
          // the real token). Requiring a logo + non-flagged status, then
          // ranking exact symbol match > verified > price, is what actually
          // puts the token someone meant to find at the top.
          let toks = (res.tokens[chainId] ?? []).filter((t) => t.logoURI && t.verificationStatus !== "flagged");
          toks.sort((a, b) => {
            const aExact = a.symbol.toLowerCase() === qLower;
            const bExact = b.symbol.toLowerCase() === qLower;
            if (aExact !== bExact) return aExact ? -1 : 1;
            const aVerified = a.verificationStatus === "verified";
            const bVerified = b.verificationStatus === "verified";
            if (aVerified !== bVerified) return aVerified ? -1 : 1;
            return Number(b.priceUSD || 0) - Number(a.priceUSD || 0);
          });
          setSearchResults(dedupeBySymbol(toks).slice(0, 25));
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setIsSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, chainId]);

  const tokens = search.trim().length >= 2 ? searchResults : defaultTokens;

  return { tokens, search, setSearch, isSearching };
}
