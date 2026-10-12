import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { getToken, TokenDetailRow } from "@/lib/api";
import { v2TokenRefetchInterval } from "@/lib/v2/tokenPage";

// No realtime swaps subscription here anymore — the row no longer carries
// a `swaps` array at all (the chart/change24h/volume stats all read the
// precomputed candles table via useCandles() instead, see
// migrations/2026-08-02-candles.sql), so there's nothing left on this
// query that a new swap would need to patch in place.
// `pollWhileMissing`: a token the indexer has not written yet (the creator just launched it) is looked up again
// every few seconds until its row exists, so its page switches to the full view by itself, for at most
// MISSING_POLL_MAX_MS (the indexer is normally a minute or two behind; past that, polling every 4 s is pointless).
const MISSING_REFETCH_MS = 4_000;
export const MISSING_POLL_MAX_MS = 10 * 60_000;

/** The poll interval while a token's row is missing: MISSING_REFETCH_MS until `since` is MISSING_POLL_MAX_MS old. */
export function missingRowPollInterval(since: number, nowMs = Date.now()): number | false {
  return nowMs - since < MISSING_POLL_MAX_MS ? MISSING_REFETCH_MS : false;
}

export function useToken(chain: ChainUiConfig | undefined, tokenAddress: string, opts?: { pollWhileMissing?: boolean }) {
  // When this page first saw the row missing (reset by a remount, i.e. a new visit).
  const missingSince = useRef<number | null>(null);
  return useQuery<TokenDetailRow | null>({
    queryKey: ["token", chain?.slug, tokenAddress.toLowerCase()],
    queryFn: () => getToken(chain as ChainUiConfig, tokenAddress),
    enabled: Boolean(chain),
    // The row now changes rarely (metadata edits, fee-collection events) —
    // no need to treat it as instantly stale the way a swaps-bearing row did.
    staleTime: 30_000,
    // A V2 row's graduation bar follows eth_collected_running, which a trade moves, so a V2 row that has not
    // graduated is re-read every few seconds. Any other row (every V1 row) returns false: no polling.
    refetchInterval: (query) => {
      if (opts?.pollWhileMissing && query.state.data === null) {
        missingSince.current ??= Date.now();
        return missingRowPollInterval(missingSince.current);
      }
      return v2TokenRefetchInterval(query.state.data);
    },
  });
}
