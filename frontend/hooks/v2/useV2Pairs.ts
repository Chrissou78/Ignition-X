"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import type { Address } from "viem";
import { v2Abis, getV2Chain } from "@/config/v2";
import { pairPerTokenFromTick, TOTAL_SUPPLY } from "@/lib/v2/math";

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
     * The launch's starting fully diluted market cap in the pair's own token (whole units): the range's
     * upper tick is the cheap edge for a token that sorts after its pair, and the whole 1e9 supply is priced
     * there. A token that sorts before its pair gets the mirrored range, which prices identically.
     */
    startMarketCap: number;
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

  const { data, isLoading, refetch } = useReadContracts({ contracts, query: { enabled: !!chain, refetchInterval: 30000 } });

  const pairs = useMemo<V2PairInfo[]>(() => {
    if (!chain) return [];
    return chain.pairs.map((p, i) => {
      const cfg = data?.[i * 2];
      const range = data?.[i * 2 + 1];
      const enabled = cfg?.status === "success" ? Boolean((cfg.result as { enabled: boolean }).enabled) : false;
      let previewRange: V2PairInfo["previewRange"] = null;
      if (range?.status === "success") {
        const [tickLower, tickUpper, meanTick] = range.result as readonly [number, number, number];
        previewRange = {
          tickLower,
          tickUpper,
          meanTick,
          startMarketCap: pairPerTokenFromTick(tickUpper, false, p.decimals) * TOTAL_SUPPLY,
        };
      }
      return { symbol: p.symbol, address: p.address, decimals: p.decimals, enabled, previewRange };
    });
  }, [chain, data]);

  return { pairs, enabledPairs: pairs.filter((p) => p.enabled), isLoading, refetch };
}
