import { useQuery } from "@tanstack/react-query";
import { formatUnits } from "viem";
import { ChainUiConfig } from "@/config/chains";

const PROJECT_SUPPLY = 1_000_000_000; // matches LaunchFactory.PROJECT_SUPPLY

export interface HolderRow {
  address: string;
  percentage: number;
}

export function useTokenHolders(chain: ChainUiConfig | undefined, tokenAddress: string, limit = 20) {
  return useQuery<HolderRow[]>({
    queryKey: ["holders", chain?.slug, tokenAddress.toLowerCase(), limit],
    enabled: Boolean(chain),
    refetchInterval: 30000,
    queryFn: async () => {
      const res = await fetch(`${chain!.explorerUrl}/api/v2/tokens/${tokenAddress}/holders?limit=${limit}`);
      if (!res.ok) throw new Error(`Blockscout holders fetch failed: ${res.status}`);
      const json = await res.json();
      const items = json.items ?? [];
      return items.slice(0, limit).map((i: any) => {
        const balanceTokens = Number(formatUnits(BigInt(i.value), 18));
        return {
          address: i.address?.hash ?? i.address,
          percentage: (balanceTokens / PROJECT_SUPPLY) * 100,
        };
      });
    },
  });
}
