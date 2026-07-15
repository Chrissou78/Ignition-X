import { useQuery } from "@tanstack/react-query";
import { TokenListEntry } from "@/hooks/useTokenList";

async function fetchPricesChunk(addrs: string[]): Promise<Record<string, number>> {
  const map: Record<string, number> = {};
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${addrs.join(",")}`);
    if (!res.ok) return map;
    const json = await res.json();
    for (const pair of json.pairs ?? []) {
      // Case 1: our target token is the base token — priceUsd applies directly.
      const baseAddr = pair.baseToken?.address?.toLowerCase();
      const basePrice = parseFloat(pair.priceUsd);
      if (baseAddr && !isNaN(basePrice) && !(baseAddr in map)) map[baseAddr] = basePrice;

      // Case 2: our target token is the quote token (this is WETH's usual role
      // in a project-token/WETH pool) — priceUsd and priceNative are both
      // expressed relative to the base token, so back out the quote token's
      // own USD price: quoteUsd = priceUsd / priceNative. Without this branch,
      // WETH (and any other token that's almost always a quote asset) never
      // gets a price at all, since it virtually never shows up as baseToken.
      const quoteAddr = pair.quoteToken?.address?.toLowerCase();
      const priceNative = parseFloat(pair.priceNative);
      if (quoteAddr && !isNaN(basePrice) && !isNaN(priceNative) && priceNative > 0 && !(quoteAddr in map)) {
        map[quoteAddr] = basePrice / priceNative;
      }
    }
  } catch {}
  return map;
}

// Best-effort USD pricing via Dexscreener, used for ranking held tokens by value
// and for the $ equivalents shown on the swap page. Tokens with no tracked pair
// simply won't get a price and the UI falls back to omitting the $ figure —
// this is a best-effort display aid, not a source of truth for anything financial.
export function useTokenPrices(tokens: TokenListEntry[]) {
  const addresses = tokens
    .filter((t) => !t.isNative)
    .map((t) => t.address.toLowerCase())
    .sort(); // stable order keeps the query key stable across renders

  return useQuery({
    queryKey: ["tokenPrices", addresses.join(",")],
    queryFn: async () => {
      const chunks: string[][] = [];
      for (let i = 0; i < addresses.length; i += 30) chunks.push(addresses.slice(i, i + 30));
      const results = await Promise.all(chunks.map(fetchPricesChunk));
      return results.reduce((acc, m) => ({ ...acc, ...m }), {} as Record<string, number>);
    },
    enabled: addresses.length > 0,
    staleTime: 60_000,
  });
}
