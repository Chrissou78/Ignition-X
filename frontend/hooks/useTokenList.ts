import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { readContracts } from "wagmi/actions";
import { isAddress } from "viem";
import { wagmiConfig as config } from "@/app/providers";
import { erc20Abi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { getLaunches } from "@/lib/api";

export interface TokenListEntry {
  address: `0x${string}`;
  symbol: string;
  name: string;
  decimals: number;
  logoURI?: string;
  isNative?: boolean;
}

// Conventional placeholder address used across dApps to represent the chain's
// native gas token (ETH) inside a token list, since native ETH has no contract.
export const NATIVE_ETH_ADDRESS = "0xEeeeeEeeeEeEeeeEeeeeEEEeeeeEeeeeeeeEEeE" as const;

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

// Looks up a single token by address on the chain's own explorer. Blockscout indexes
// icon_url per-token, not just for the top-25 leaderboard, so this covers freshly
// launched or long-tail contracts the explorer has already picked up metadata for.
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

// Dexscreener tracks pool/pair data (and a submitted logo) for essentially every
// actively-traded token, including ones launched through third-party launchpads
// like Noxa whose logos Blockscout never indexed. Used as a backfill when the
// explorer/on-chain lookup above resolved the token but came back with no icon.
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

export function useTokenList(chain: ChainUiConfig | undefined) {
  const [search, setSearch] = useState("");

  const { data: launches } = useQuery({
    queryKey: ["launches", chain?.slug],
    queryFn: () => getLaunches(chain!),
    enabled: !!chain,
  });

  const { data: explorerTokens } = useQuery({
    queryKey: ["explorerTokens", chain?.slug],
    queryFn: () => fetchExplorerTokens(chain!),
    enabled: !!chain,
    staleTime: 5 * 60_000, // top-tokens list doesn't need to refetch every render
  });

  const knownTokens: TokenListEntry[] = useMemo(() => {
    if (!chain) return [];

    const seen = new Set<string>();
    const merged: TokenListEntry[] = [];

    const pushUnique = (t: TokenListEntry) => {
      const key = t.address.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(t);
    };

    // Native ETH always first — distinct from WETH, no contract address of its own.
    pushUnique({
      address: NATIVE_ETH_ADDRESS,
      symbol: chain.nativeCurrencyLabel,
      name: "Ether",
      decimals: 18,
      isNative: true,
      logoURI: "/icons/eth.svg",
    });

    // WETH always second
    pushUnique({
      address: chain.wethAddress,
      symbol: "WETH",
      name: "Wrapped ETH",
      decimals: 18,
      logoURI: "/icons/weth.svg",
    });

    // Verified/standard tokens from the chain's own explorer (USDG, USDe, etc.)
    (explorerTokens ?? []).forEach(pushUnique);

    // Tokens launched through this platform
    (launches ?? []).forEach((l: any) =>
      pushUnique({
        address: l.token_address as `0x${string}`,
        symbol: l.symbol,
        name: l.name,
        decimals: 18,
        logoURI: l.logo_url,
      })
    );

    return merged;
  }, [chain, launches, explorerTokens]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return knownTokens;
    return knownTokens.filter(
      (t) => t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.address.toLowerCase() === q
    );
  }, [search, knownTokens]);

  const isUnknownAddress = isAddress(search) && !knownTokens.some((t) => t.address.toLowerCase() === search.toLowerCase());

  const { data: resolved, isLoading: isResolving } = useQuery({
    queryKey: ["resolveToken", chain?.slug, search],
    queryFn: async (): Promise<TokenListEntry | null> => {
      const addr = search as `0x${string}`;

      // Try the explorer first — it can supply a logo and a name/symbol Blockscout
      // has already indexed, which raw on-chain calls below can never provide.
      let base: TokenListEntry | null = chain ? await fetchExplorerTokenByAddress(chain, addr) : null;

      // Fallback: raw on-chain symbol()/decimals() calls for a contract the
      // explorer hasn't indexed yet (e.g. deployed moments ago).
      if (!base) {
        const results = await readContracts(config, {
          contracts: [
            { address: addr, abi: erc20Abi, functionName: "symbol" },
            { address: addr, abi: erc20Abi, functionName: "decimals" },
          ],
        });
        const symbolRes = results[0];
        const decimalsRes = results[1];
        if (symbolRes.status !== "success") return null; // not a valid ERC20
        base = {
          address: addr,
          symbol: symbolRes.result as string,
          name: symbolRes.result as string,
          decimals: (decimalsRes.status === "success" ? decimalsRes.result : 18) as number,
        };
      }

      // Backfill a missing icon from Dexscreener — covers third-party-launchpad
      // tokens (e.g. Noxa) whose logo Blockscout never indexed but that already
      // have an active, tracked trading pair.
      if (!base.logoURI) {
        const dsIcon = await fetchDexscreenerIcon(addr);
        if (dsIcon) base.logoURI = dsIcon;
      }

      return base;
    },
    enabled: isUnknownAddress,
    retry: false,
    staleTime: Infinity,
  });

  const results = resolved ? [resolved, ...filtered] : filtered;

  return { tokens: results, search, setSearch, isResolving: isUnknownAddress && isResolving };
}
