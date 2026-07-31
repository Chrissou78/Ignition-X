import { useQuery } from "@tanstack/react-query";
import { TokenListEntry } from "@/hooks/useTokenList";

async function fetchPricesChunk(addrs: string[]): Promise<Record<string, number>> {
  // Keyed by address -> the best (highest-liquidity) candidate seen so far.
  // A plain first-match-wins was fragile: querying a chain's real WETH
  // alongside some unrelated fresh-launch project token in the same request
  // (as the swap page's combined "You pay"/"You receive" price lookup does)
  // could return that project token's own thin pool BEFORE any deeper WETH
  // pair, silently locking in an implausible back-derived WETH price for the
  // rest of the session (confirmed: a low-liquidity pool made "You pay"
  // show a fixed, wildly-wrong $ figure for native ETH).
  const best: Record<string, { price: number; liquidity: number }> = {};
  const consider = (addr: string | undefined, price: number, liquidity: number) => {
    if (!addr || isNaN(price)) return;
    if (!best[addr] || liquidity > best[addr].liquidity) best[addr] = { price, liquidity };
  };
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${addrs.join(",")}`);
    if (!res.ok) return {};
    const json = await res.json();
    for (const pair of json.pairs ?? []) {
      const liquidity = Number(pair.liquidity?.usd) || 0;
      const basePrice = parseFloat(pair.priceUsd);

      // Case 1: our target token is the base token — priceUsd applies directly.
      consider(pair.baseToken?.address?.toLowerCase(), basePrice, liquidity);

      // Case 2: our target token is the quote token (this is WETH's usual role
      // in a project-token/WETH pool) — priceUsd and priceNative are both
      // expressed relative to the base token, so back out the quote token's
      // own USD price: quoteUsd = priceUsd / priceNative. Without this branch,
      // WETH (and any other token that's almost always a quote asset) never
      // gets a price at all, since it virtually never shows up as baseToken.
      const priceNative = parseFloat(pair.priceNative);
      if (!isNaN(priceNative) && priceNative > 0) {
        consider(pair.quoteToken?.address?.toLowerCase(), basePrice / priceNative, liquidity);
      }
    }
  } catch {}
  const map: Record<string, number> = {};
  for (const [addr, v] of Object.entries(best)) map[addr] = v.price;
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
