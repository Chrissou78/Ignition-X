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
}

export function useTokenList(chain: ChainUiConfig | undefined) {
  const [search, setSearch] = useState("");

  const { data: launches } = useQuery({
    queryKey: ["launches", chain?.slug],
    queryFn: () => getLaunches(chain!),
    enabled: !!chain,
  });

  const knownTokens: TokenListEntry[] = useMemo(() => {
    if (!chain) return [];
    const base: TokenListEntry[] = [
      { address: chain.wethAddress, symbol: "WETH", name: "Wrapped ETH", decimals: 18 },
    ];
    const launched = (launches ?? []).map((l: any) => ({
      address: l.token_address as `0x${string}`,
      symbol: l.symbol,
      name: l.name,
      decimals: 18,
      logoUrl: l.logo_url,
    }));
    return [...base, ...launched];
  }, [chain, launches]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return knownTokens;
    return knownTokens.filter(
      (t) => t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.address.toLowerCase() === q
    );
  }, [search, knownTokens]);

  // If the search string is a valid address not already in the list, resolve it live on-chain.
  const isUnknownAddress = isAddress(search) && !knownTokens.some((t) => t.address.toLowerCase() === search.toLowerCase());

  const { data: resolved, isLoading: isResolving } = useQuery({
    queryKey: ["resolveToken", chain?.slug, search],
    queryFn: async (): Promise<TokenListEntry | null> => {
      const addr = search as `0x${string}`;
      const results = await readContracts(config, {
        contracts: [
          { address: addr, abi: erc20Abi, functionName: "symbol" },
          { address: addr, abi: erc20Abi, functionName: "decimals" },
        ],
      });
      const symbolRes = results[0];
      const decimalsRes = results[1];
      if (symbolRes.status !== "success") return null; // not a valid ERC20
      return {
        address: addr,
        symbol: symbolRes.result as string,
        name: symbolRes.result as string,
        decimals: (decimalsRes.status === "success" ? decimalsRes.result : 18) as number,
      };
    },
    enabled: isUnknownAddress,
    retry: false,
    staleTime: Infinity,
  });

  const results = resolved ? [resolved, ...filtered] : filtered;

  return { tokens: results, search, setSearch, isResolving: isUnknownAddress && isResolving };
}
