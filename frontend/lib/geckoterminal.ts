// frontend/lib/geckoterminal.ts
export interface SwapPoint {
  timestamp: string;
  price: number;
}

// GeckoTerminal's network slugs don't always match a chain's common name —
// this is a small manual map you'll need to extend if you add more chains.
const GECKOTERMINAL_NETWORK_SLUGS: Record<string, string> = {
  robinhood: "robinhood",
};

export async function getGeckoTerminalOhlcv(
  chainSlug: string,
  poolAddress: string,
  projectTokenAddress: string,
  timeframe: "day" | "hour" | "minute" = "hour",
  aggregate = 1,
  limit = 100
): Promise<SwapPoint[]> {
  const network = GECKOTERMINAL_NETWORK_SLUGS[chainSlug];
  if (!network) return [];

  try {
    const res = await fetch(
      `https://api.geckoterminal.com/api/v2/networks/${network}/pools/${poolAddress}/ohlcv/${timeframe}` +
        `?aggregate=${aggregate}&limit=${limit}`
    );
    if (!res.ok) return [];
    const json = await res.json();
    const list = json?.data?.attributes?.ohlcv_list ?? [];

    // GeckoTerminal labels one side of the pool "base" and the other "quote" —
    // that labeling doesn't always match which token we consider "the project token."
    // Compare addresses directly instead of assuming, so price direction is never guessed.
    const baseAddr = json?.meta?.base?.address?.toLowerCase();
    const geckoBaseIsProject = baseAddr === projectTokenAddress.toLowerCase();

    // Each row: [unixTimestamp, open, high, low, close, volume]
    return list
      .map(([ts, , , , close]: number[]) => ({
        timestamp: new Date(ts * 1000).toISOString(),
        price: geckoBaseIsProject ? close : 1 / close,
      }))
      .reverse(); // GeckoTerminal returns newest-first; chart wants oldest-first
  } catch {
    return [];
  }
}
