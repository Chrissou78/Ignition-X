// hooks/useCollectionsWithStats.ts
// Mirrors useLaunchesWithStats.ts's shape for NFT collections — much
// simpler, since there's no bonding curve/market cap to compute, just the
// collection row plus its minted-count/floor-price (already aggregated
// server-side by getNftCollections).
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { getNftCollections, NftCollectionListRow } from "@/lib/nftApi";

export function useCollectionsWithStats(chain: ChainUiConfig | undefined) {
  const query = useQuery<NftCollectionListRow[]>({
    queryKey: ["nftCollections", chain?.slug],
    queryFn: () => getNftCollections(chain!),
    enabled: !!chain,
    // Same polling cadence as the token launchpad's listing page — frequent
    // enough that a just-created collection or mint shows up without a
    // manual refresh, cheap enough not to matter at this scale.
    refetchInterval: 15000,
  });

  return {
    collections: query.data ?? [],
    isLoading: query.isLoading,
    isError: query.isError,
  };
}
