import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { isV2Enabled } from "@/config/v2";
import { getV2LaunchByToken } from "@/lib/api";

// Null for any token that is not an Ignition X V2 launch, and always null (with no query sent) while the V2
// switch is off, so V1 pages do not so much as ask the table about a version column that may not exist yet.
export function useV2LaunchByToken(chain: ChainUiConfig | undefined, tokenAddress: string | undefined) {
  return useQuery({
    queryKey: ["v2LaunchByToken", chain?.slug, tokenAddress?.toLowerCase()],
    queryFn: () => getV2LaunchByToken(chain!, tokenAddress!),
    enabled: !!chain && !!tokenAddress && isV2Enabled(chain.chainId),
    staleTime: 5 * 60_000,
    // A failed lookup leaves the swap page as it was rather than blocking it.
    retry: false,
  });
}
