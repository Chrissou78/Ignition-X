import { useQuery } from "@tanstack/react-query";
import { TokenListEntry } from "@/hooks/useTokenList";

async function fetchPricesChunk(addrs: string[]): Promise<Record<string, number>> {
  const map: Record<string, number> = {};
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${addrs.join(",")}`);
    if (!res.ok) return map;
    const json = await res.json();
    for (const pair of json.pairs ?? []) {
      const addr = pair.baseToken?.address?.toLowerCase();
      const price = parseFloat(pair.priceUsd);
      if (addr && !isNaN(price)) map[addr] = price;
    }
  } catch {}
  return map;
}

// Best-effort USD pricing via Dexscreener, used only to rank held tokens by value.
// Tokens with no tracked pair simply won't get a price and fall back to amount-based
// sorting instead — this is a ranking aid, not a source of truth for displayed prices.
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
