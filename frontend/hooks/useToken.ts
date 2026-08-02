import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { getToken, TokenDetailRow } from "@/lib/api";

// No realtime swaps subscription here anymore — the row no longer carries
// a `swaps` array at all (the chart/change24h/volume stats all read the
// precomputed candles table via useCandles() instead, see
// migrations/2026-08-02-candles.sql), so there's nothing left on this
// query that a new swap would need to patch in place.
export function useToken(chain: ChainUiConfig | undefined, tokenAddress: string) {
  return useQuery<TokenDetailRow | null>({
    queryKey: ["token", chain?.slug, tokenAddress.toLowerCase()],
    queryFn: () => getToken(chain as ChainUiConfig, tokenAddress),
    enabled: Boolean(chain),
    // The row now changes rarely (metadata edits, fee-collection events) —
    // no need to treat it as instantly stale the way a swaps-bearing row did.
    staleTime: 30_000,
  });
}
