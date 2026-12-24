"use client";

// The current price of the chain's native currency in dollars, for display only.
//
// PROBETS keeps every amount in the native currency; a dollar figure beside it is a reading
// aid at today's price, never the amount of record. Priced off the chain's wrapped native
// (WETH on Robinhood), the same pool the server uses.
import { ChainUiConfig } from "@/config/chains";
import { useTokenPrices } from "@/hooks/useTokenPrices";

export function useNativeUsd(chain: ChainUiConfig | undefined): number | undefined {
  // Always called (hooks rule); with no chain it asks for nothing and answers undefined.
  const { data } = useTokenPrices(
    chain ? [{ address: chain.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any] : [],
  );
  return chain ? data?.[chain.wethAddress.toLowerCase()] : undefined;
}
