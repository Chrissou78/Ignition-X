import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";

/**
 * Whether Dexscreener's "Enhanced Token Info" has been paid for on this token.
 *
 * Paying is permanent and irreversible, so this is a latching flag: once
 * it's recorded in launch_metadata.dex_paid, nothing here queries again —
 * `knownPaid` short-circuits the request entirely, and the /api/dex-paid
 * route serves from the DB rather than calling Dexscreener too.
 */
export function useDexPaid(
  chain: ChainUiConfig | undefined,
  tokenAddress: string | undefined,
  knownPaid?: boolean | null
) {
  const slug = chain?.dexscreenerSlug;

  const query = useQuery({
    queryKey: ["dexPaid", chain?.slug, tokenAddress?.toLowerCase()],
    queryFn: async (): Promise<boolean> => {
      const res = await fetch(
        `/api/dex-paid?chain=${encodeURIComponent(chain!.slug)}&token=${encodeURIComponent(tokenAddress!)}`
      );
      if (!res.ok) return false;
      return Boolean((await res.json())?.dexPaid);
    },
    // Skipped when already known paid (nothing left to learn), and on chains
    // Dexscreener doesn't index at all.
    enabled: Boolean(slug && tokenAddress && !knownPaid),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  // Built here rather than returned by the route, because it needs nothing
  // the route knows: dexscreenerSlug plus the token address is the whole
  // URL. That matters for the latched path — a token already recorded as
  // paid never calls the route at all, so a URL that arrived in the response
  // would be missing for exactly the tokens most likely to have one.
  //
  // Dexscreener resolves a TOKEN address to that token's page; the pair
  // address would be more canonical, but its orders endpoint does not return
  // one and fetching a pair purely to build a link is not worth a request.
  const url = slug && tokenAddress ? `https://dexscreener.com/${slug}/${tokenAddress}` : null;

  return { dexPaid: knownPaid ? true : query.data ?? false, url };
}
