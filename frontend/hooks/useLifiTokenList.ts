"use client";

import { useEffect, useMemo, useState } from "react";
import { getTokens, getTokenBalances, getChains } from "@lifi/sdk";
import { ChainType, TokenTag, type Token } from "@lifi/types";
import { lifi } from "@/lib/lifi";
import { useLifiCustomTokens } from "@/hooks/useLifiCustomTokens";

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

// EVM addresses are hex and case-insensitive (safe to normalize); Solana
// (base58) and Sui (hex but case-sensitive by convention elsewhere in this
// app) addresses are not — lowercasing a base58 mint can collide with or
// simply fail to match a different token entirely. Only normalize the case
// we know is safe.
export function balanceKey(address: string): string {
  return address.startsWith("0x") ? address.toLowerCase() : address;
}

// Unlike dedupeBySymbol (used for the curated majors/stables catalogs,
// where a symbol collision means the same asset showing up twice), a pinned
// custom token needs to survive being merged in even if it happens to share
// a symbol with something already listed — that's exactly the "unlisted
// look-alike contract" case pinning exists for. Address is the only safe
// identity to dedupe custom tokens against.
function dedupeByAddress(tokens: Token[]): Token[] {
  const seen = new Set<string>();
  const out: Token[] = [];
  for (const t of tokens) {
    const key = balanceKey(t.address);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function useLifiTokenList(chainId: number | undefined, walletAddress?: string, selectedToken?: Token | null) {
  const [defaultTokens, setDefaultTokens] = useState<Token[]>([]);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Token[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [balancesLoading, setBalancesLoading] = useState(false);
  const { customTokens, pinToken, unpinToken } = useLifiCustomTokens(chainId);

  useEffect(() => {
    if (!chainId) {
      setDefaultTokens([]);
      return;
    }
    let cancelled = false;
    Promise.all([
      getTokens(lifi, { chains: [chainId], tags: [TokenTag.MAJOR_ASSET] }),
      getTokens(lifi, { chains: [chainId], tags: [TokenTag.STABLECOIN] }),
      // MAJOR_ASSET is LI.FI's own curation, not guaranteed to include a
      // chain's actual native token — confirmed empty for Sui specifically
      // (SUI itself isn't tagged major_asset in their catalog), which
      // silently dropped it from the picker entirely. getChains()'s
      // nativeToken field is the same data LI.FI's own execution engine
      // trusts, so it's used here directly instead of depending on tags.
      //
      // getChains() with NO chainTypes filter defaults to EVM-only on
      // LI.FI's own API (confirmed live: an unfiltered /chains call returns
      // 69 chains, all chainType "EVM", zero SVM/MVM) — so Sui (and Solana)
      // never actually matched `c.id === chainId` here, silently defeating
      // this whole fallback for exactly the non-EVM chains it exists for.
      getChains(lifi, { chainTypes: [ChainType.EVM, ChainType.SVM, ChainType.MVM] }),
    ])
      .then(([majors, stables, chains]) => {
        if (cancelled) return;
        const nativeToken = chains.find((c) => c.id === chainId)?.nativeToken;
        const combined = [
          ...(nativeToken ? [nativeToken] : []),
          ...(majors.tokens[chainId] ?? []),
          ...(stables.tokens[chainId] ?? []),
        ];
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

  // Pinned tokens (searched-by-address, not part of LI.FI's curated list)
  // stay visible in the default picker even with the search box empty —
  // that's the whole point of pinning one.
  const tokens = useMemo(() => {
    if (search.trim().length >= 2) return searchResults;
    return dedupeByAddress([...defaultTokens, ...customTokens]);
  }, [search, searchResults, defaultTokens, customTokens]);

  // Whatever token is currently selected must always have its balance
  // fetched, even if it's neither in the curated default list nor pinned —
  // otherwise picking a token via search, then clearing the search box (or
  // just closing the dropdown), silently reverts `tokens` to the
  // default+pinned set, drops the selected token out of the balance query
  // below, and its displayed balance falls back to "0" even though it was
  // correctly fetched a moment earlier.
  const tokensForBalance = useMemo(() => {
    if (!selectedToken) return tokens;
    if (tokens.some((t) => balanceKey(t.address) === balanceKey(selectedToken.address))) return tokens;
    return [...tokens, selectedToken];
  }, [tokens, selectedToken]);

  // A direct on-chain balance check, not a LI.FI-side lookup — getTokenBalances
  // just dispatches to whichever SDKProvider matches each token's chain (the
  // same Ethereum/Solana/Sui providers wired in lib/lifi.ts), which reads
  // balanceOf/native balance straight from that chain's own RPC (confirmed
  // against @lifi/sdk-provider-ethereum's source: viem's readContract/
  // multicall against a real public client, no LI.FI backend involved).
  useEffect(() => {
    if (!walletAddress || tokensForBalance.length === 0) {
      setBalances({});
      setBalancesLoading(false);
      return;
    }
    let cancelled = false;
    setBalancesLoading(true);
    getTokenBalances(lifi, walletAddress, tokensForBalance)
      .then((results) => {
        if (cancelled) return;
        const next: Record<string, bigint> = {};
        for (const t of results) {
          if (t.amount !== undefined) next[balanceKey(t.address)] = t.amount;
        }
        setBalances(next);
      })
      .catch(() => {
        if (!cancelled) setBalances({});
      })
      .finally(() => {
        if (!cancelled) setBalancesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [walletAddress, tokensForBalance]);

  const isPinned = (address: string) => customTokens.some((t) => balanceKey(t.address) === balanceKey(address));
  const isDefault = (address: string) => defaultTokens.some((t) => balanceKey(t.address) === balanceKey(address));

  return {
    tokens, search, setSearch, isSearching, balances, balancesLoading,
    pinToken, unpinToken, isPinned, isDefault,
  };
}
