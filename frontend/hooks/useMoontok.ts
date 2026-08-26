import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import type { MoontokResult } from "@/lib/moontok";

/**
 * Whether this token is indexed on Moontok.
 *
 * Note the deliberate difference from useDexPaid. Paying Dexscreener is
 * irreversible, so that flag latches in the database and is never re-checked.
 * A Moontok listing can be REMOVED — their own unlisted page says as much
 * ("the pool was drained or removed") — so this never persists and never
 * latches. It is a live read, cached for half an hour at the edge.
 *
 * See app/api/moontok/route.ts for why this is a scrape and how it fails
 * closed.
 */
export function useMoontok(chain: ChainUiConfig | undefined, tokenAddress: string | undefined) {
  const query = useQuery({
    queryKey: ["moontok", chain?.slug, tokenAddress?.toLowerCase()],
    queryFn: async (): Promise<MoontokResult> => {
      const res = await fetch(
        `/api/moontok?chain=${encodeURIComponent(chain!.slug)}&token=${encodeURIComponent(tokenAddress!)}`
      );
      if (!res.ok) return { listed: false, pair: null, name: null, url: null };
      return res.json();
    },
    // Skipped entirely on chains Moontok doesn't index.
    enabled: Boolean(chain?.moontokSlug && tokenAddress),
    staleTime: 30 * 60_000,
    retry: 1,
  });

  return query.data ?? { listed: false, pair: null, name: null, url: null };
}
