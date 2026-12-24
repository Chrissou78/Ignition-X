"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import type { Address } from "viem";
import { v2Abis, getV2Chain } from "@/config/v2";
import { startMarketCap } from "@/lib/v2/math";

export interface V2PairInfo {
  symbol: string;
  address: Address;
  decimals: number;
  /** The factory's `pairConfig(pair).enabled`; a pair the factory has switched off cannot be launched against. */
  enabled: boolean;
  /**
   * What a launch against this pair would get right now (`factory.previewRange`), or null when the factory
   * refuses (oracle unavailable or too thin, price out of range) so the launch form can say so.
   */
  previewRange: {
    tickLower: number;
    tickUpper: number;
    meanTick: number;
    /**
     * The launch's starting fully diluted market cap in ETH, the unit every pair's launch is priced to (about
     * 1.045). The range's upper tick is the cheap edge for a token that sorts after its pair; the whole 1e9
     * supply is priced there in the pair token and converted with the reference pool's mean tick (a token that
     * sorts before its pair gets the mirrored range and the same price).
     */
    startMarketCapEth: number;
    /** The same value in whole units of the pair token (USDG, cbBTC, ETH). */
    startMarketCapPair: number;
  } | null;
}

// The pairs the factory lists for the chain, each with its live enabled flag and range preview. Nothing is
// read when V2 is off, so the V1 site never touches the V2 factory.
export function useV2Pairs(chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;

  const contracts = useMemo(
    () =>
      chain
        ? chain.pairs.flatMap((p) => [
            { address: chain.factory, abi: v2Abis.factory, functionName: "pairConfig" as const, args: [p.address] as const, chainId: chain.chainId },
            { address: chain.factory, abi: v2Abis.factory, functionName: "previewRange" as const, args: [p.address] as const, chainId: chain.chainId },
          ])
        : [],
    [chain],
  );

  const { data, isLoading, isFetching, refetch } = useReadContracts({ contracts, query: { enabled: !!chain, refetchInterval: 30000 } });

  const pairs = useMemo<V2PairInfo[]>(() => {
    if (!chain) return [];
    return chain.pairs.map((p, i) => {
      const cfg = data?.[i * 2];
      const range = data?.[i * 2 + 1];
      const enabled = cfg?.status === "success" ? Boolean((cfg.result as { enabled: boolean }).enabled) : false;
      let previewRange: V2PairInfo["previewRange"] = null;
      if (range?.status === "success") {
        const [tickLower, tickUpper, meanTick] = range.result as readonly [number, number, number];
        const cap = startMarketCap({ tickUpper, meanTick }, p.address, chain.weth, p.decimals);
        previewRange = { tickLower, tickUpper, meanTick, startMarketCapEth: cap.eth, startMarketCapPair: cap.pair };
      }
      return { symbol: p.symbol, address: p.address, decimals: p.decimals, enabled, previewRange };
    });
  }, [chain, data]);

  // True when not one pair's settings could be read: the chain's RPC refused or is unreachable from the visitor's
  // network. That says nothing about the pairs, so the form must not report them as closed.
  const unreadable = !!chain && !isLoading && chain.pairs.length > 0 && chain.pairs.every((_, i) => data?.[i * 2]?.status !== "success");

  return { pairs, enabledPairs: pairs.filter((p) => p.enabled), isLoading, isFetching, unreadable, refetch };
}
