// hooks/useCampaignsWithStats.ts
// Mirrors useCollectionsWithStats.ts's shape for Music RWA campaigns — the
// row from getCampaigns already carries everything the browse page needs
// (total_raised/funding_goal/state), no extra aggregate queries required.
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { getCampaigns, MusicCampaignRow } from "@/lib/musicRwaApi";

export function useCampaignsWithStats(chain: ChainUiConfig | undefined) {
  const query = useQuery<MusicCampaignRow[]>({
    queryKey: ["musicCampaigns", chain?.slug],
    queryFn: () => getCampaigns(chain!),
    enabled: !!chain,
    // Same polling cadence as useCollectionsWithStats — frequent enough that
    // a just-created campaign or investment shows up without a manual
    // refresh, cheap enough not to matter at this scale.
    refetchInterval: 15000,
  });

  return {
    campaigns: query.data ?? [],
    isLoading: query.isLoading,
    isError: query.isError,
  };
}
