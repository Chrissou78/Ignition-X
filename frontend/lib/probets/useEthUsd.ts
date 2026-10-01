"use client";

// The current ETH price in dollars, for display only.
//
// PROBETS keeps every amount in ETH; a dollar figure beside it is a reading
// aid at today's price, never the amount of record. Priced off WETH, the same
// pool the server uses.
import { ChainUiConfig } from "@/config/chains";
import { useTokenPrices } from "@/hooks/useTokenPrices";

export function useEthUsd(chain: ChainUiConfig): number | undefined {
  const { data } = useTokenPrices([
    { address: chain.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  return data?.[chain.wethAddress.toLowerCase()];
}
