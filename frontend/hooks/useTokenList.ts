import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { readContracts } from "wagmi/actions";
import { isAddress } from "viem";
import { wagmiConfig as config } from "@/app/providers";
import { erc20Abi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { getLaunches } from "@/lib/api";
import { useCustomTokens } from "@/hooks/useCustomTokens";

export interface TokenListEntry {
  address: `0x${string}`;
  symbol: string;
  name: string;
  decimals: number;
  logoURI?: string;
  isNative?: boolean;
  isCustom?: boolean;
}

export const NATIVE_ETH_ADDRESS = "0xEeeeeEeeeEeEeeeEeeeeEEEeeeeEeeeeeeeEEeE" as const;

// Real, on-chain, but obsolete — never our own `launches` table (this
// deployment predates/bypassed it), just picked up by the explorer's
// live top-tokens list since Blockscout doesn't flag it as scam. Excluded
// regardless of which source (explorer, launches, custom) would otherwise
// surface it.
const OBSOLETE_TOKEN_ADDRESSES = new Set<string>([
  "0xcddb2d9838b7edab2f04af4943a6efe42c2f9f49", // $Stag (StagWifHood) — abandoned first attempt, superseded by STAG at 0xcC142366735c882F7885d3c747db99e45E13E453
]);

async function fetchExplorerTokens(chain: ChainUiConfig): Promise<TokenListEntry[]> {
  try {
    const res = await fetch(
      `${chain.explorerUrl}/api/v2/tokens?type=ERC-20&sort=circulating_market_cap&limit=25`
    );
    if (!res.ok) return [];
    const json = await res.json();
    return (json.items ?? [])
      .filter((t: any) => t.reputation !== "scam" && t.symbol && t.name)
      .map((t: any) => ({
        address: t.address_hash as `0x${string}`,
        symbol: t.symbol,
        name: t.name,
        decimals: Number(t.decimals ?? 18),
        logoURI: t.icon_url ?? undefined,
      }));
  } catch {
    return [];
  }
}

async function fetchExplorerTokenByAddress(
  chain: ChainUiConfig,
  addr: `0x${string}`
): Promise<TokenListEntry | null> {
  try {
    const res = await fetch(`${chain.explorerUrl}/api/v2/tokens/${addr}`);
    if (!res.ok) return null;
    const t = await res.json();
    if (!t?.symbol) return null;
    return {
      address: addr,
      symbol: t.symbol,
      name: t.name ?? t.symbol,
      decimals: Number(t.decimals ?? 18),
      logoURI: t.icon_url ?? undefined,
    };
  } catch {
    return null;
  }
}

async function fetchDexscreenerIcon(addr: string): Promise<string | undefined> {
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${addr}`);
    if (!res.ok) return undefined;
    const json = await res.json();
    const pair = (json.pairs ?? []).find((p: any) => p?.info?.imageUrl);
    return pair?.info?.imageUrl ?? undefined;
  } catch {
    return undefined;
  }
}

// Text-based lookup #1: your own chain's explorer search — works for symbol/name
// substrings against anything Blockscout has indexed, including testnet.
// NOTE: assumes Blockscout's documented v2 `/api/v2/search` shape; verify against
// your deployment and adjust the item mapping below if the response differs.
async function fetchExplorerSearch(chain: ChainUiConfig, query: string): Promise<TokenListEntry[]> {
  try {
    const res = await fetch(`${chain.explorerUrl}/api/v2/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) return [];
    const json = await res.json();
    return (json.items ?? [])
      .filter((i: any) => i.type === "token" && i.address)
      .map((i: any) => ({
        address: i.address as `0x${string}`,
        symbol: i.symbol ?? i.name ?? "?",
        name: i.name ?? i.symbol ?? "Unknown",
        decimals: Number(i.decimals ?? 18),
        logoURI: i.icon_url ?? undefined,
      }));
  } catch {
    return [];
  }
}

// Text-based lookup #2: Dexscreener's own search, which covers third-party-launchpad
// tokens (e.g. anything from Noxa) that your own explorer may not have icons for,
// as long as the token has an active tracked pair.
async function fetchDexscreenerSearch(chainSlug: string, query: string): Promise<TokenListEntry[]> {
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) return [];
    const json = await res.json();
    const seen = new Set<string>();
    const out: TokenListEntry[] = [];
    for (const pair of json.pairs ?? []) {
      if (pair.chainId !== chainSlug) continue;
      const addr = pair.baseToken?.address;
      if (!addr || seen.has(addr.toLowerCase())) continue;
      seen.add(addr.toLowerCase());
      out.push({
        address: addr as `0x${string}`,
        symbol: pair.baseToken.symbol,
        name: pair.baseToken.name,
        decimals: 18, // placeholder only — clicking a suggestion re-resolves via address lookup for the real value
        logoURI: pair.info?.imageUrl,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function useTokenList(chain: ChainUiConfig | undefined) {
  const [search, setSearch] = useState("");
  const { customTokens, addCustomToken, removeCustomToken } = useCustomTokens(chain?.slug);

  const { data: launches } = useQuery({
    queryKey: ["launches", chain?.slug],
    queryFn: () => getLaunches(chain!),
    enabled: !!chain,
  });

  const { data: explorerTokens } = useQuery({
    queryKey: ["explorerTokens", chain?.slug],
    queryFn: () => fetchExplorerTokens(chain!),
    enabled: !!chain,
    staleTime: 5 * 60_000,
  });

  const knownTokens: TokenListEntry[] = useMemo(() => {
    if (!chain) return [];
    const seen = new Set<string>();
    const merged: TokenListEntry[] = [];
    const pushUnique = (t: TokenListEntry) => {
      const key = t.address.toLowerCase();
      if (seen.has(key) || OBSOLETE_TOKEN_ADDRESSES.has(key)) return;
      seen.add(key);
      merged.push(t);
    };

    pushUnique({
      address: NATIVE_ETH_ADDRESS, symbol: chain.nativeCurrencyLabel, name: "Ether",
      decimals: 18, isNative: true, logoURI: "/icons/eth.svg",
    });
    pushUnique({
      address: chain.wethAddress, symbol: "WETH", name: "Wrapped ETH",
      decimals: 18, logoURI: "/icons/weth.svg",
    });
    (explorerTokens ?? []).forEach(pushUnique);
    customTokens.forEach(pushUnique);
    (launches ?? []).forEach((l: any) =>
      pushUnique({
        address: l.token_address as `0x${string}`, symbol: l.symbol, name: l.name,
        // logo_url lives nested under launch_metadata (see getLaunches in
        // lib/api.ts), not directly on the launch row — l.logo_url was
        // always undefined, silently falling through to the generic
        // fallback icon for every launched token in the picker.
        decimals: 18, logoURI: l.launch_metadata?.logo_url,
      })
    );
    return merged;
  }, [chain, launches, explorerTokens, customTokens]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return knownTokens;
    return knownTokens.filter(
      (t) => t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.address.toLowerCase() === q
    );
  }, [search, knownTokens]);

  const isUnknownAddress = isAddress(search) && !knownTokens.some((t) => t.address.toLowerCase() === search.toLowerCase());
  const isTextQuery = search.trim().length >= 2 && !isAddress(search.trim());

  const { data: resolved, isLoading: isResolving } = useQuery({
    queryKey: ["resolveToken", chain?.slug, search],
    queryFn: async (): Promise<TokenListEntry | null> => {
      const addr = search as `0x${string}`;
      let base: TokenListEntry | null = chain ? await fetchExplorerTokenByAddress(chain, addr) : null;
      if (!base) {
        const results = await readContracts(config, {
          contracts: [
            { address: addr, abi: erc20Abi, functionName: "symbol", chainId: chain?.chainId },
            { address: addr, abi: erc20Abi, functionName: "decimals", chainId: chain?.chainId },
          ],
        });
        const symbolRes = results[0];
        const decimalsRes = results[1];
        if (symbolRes.status !== "success") return null;
        base = {
          address: addr, symbol: symbolRes.result as string, name: symbolRes.result as string,
          decimals: (decimalsRes.status === "success" ? decimalsRes.result : 18) as number,
        };
      }
      if (!base.logoURI) {
        const dsIcon = await fetchDexscreenerIcon(addr);
        if (dsIcon) base.logoURI = dsIcon;
      }
      return { ...base, isCustom: true };
    },
    enabled: isUnknownAddress,
    retry: false,
    staleTime: Infinity,
  });

  // Symbol/name suggestions for a plain-text query like "stag" — these are display-only;
  // clicking one fills the search box with the real address, which then routes through
  // the accurate `resolved` query above so decimals/icon come from a real lookup, not a guess.
  const { data: textSearchResults, isLoading: isSearching } = useQuery({
    queryKey: ["searchTokens", chain?.slug, search],
    queryFn: async (): Promise<TokenListEntry[]> => {
      const q = search.trim();
      if (!chain) return [];
      const [fromExplorer, fromDex] = await Promise.all([
        fetchExplorerSearch(chain, q),
        fetchDexscreenerSearch(chain.slug, q),
      ]);
      const seen = new Set<string>();
      const combined: TokenListEntry[] = [];
      [...fromExplorer, ...fromDex].forEach((t) => {
        const key = t.address.toLowerCase();
        if (seen.has(key) || OBSOLETE_TOKEN_ADDRESSES.has(key)) return;
        if (knownTokens.some((k) => k.address.toLowerCase() === key)) return; // already shown above
        seen.add(key);
        combined.push(t);
      });
      return combined.slice(0, 8);
    },
    enabled: isTextQuery,
    staleTime: 30_000,
  });

  const results = resolved ? [resolved, ...filtered] : filtered;

  return {
    tokens: results,
    search,
    setSearch,
    isResolving: isUnknownAddress && isResolving,
    textSearchResults: textSearchResults ?? [],
    isSearching: isTextQuery && isSearching,
    addCustomToken,
    removeCustomToken,
  };
}
