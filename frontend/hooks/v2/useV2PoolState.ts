"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import type { LaunchRow } from "@/lib/api";
import { v4StateViewAbi } from "@/config/abis";
import { getV2Chain } from "@/config/v2";

const POLL_MS = 6000;

// The live price state of a V2 launch's V4 pool, read from StateView by pool id (a V4 pool has no contract of
// its own to read). The tick feeds price and bonding progress; liquidity tells whether anything is left to
// buy. Nothing is read for a V1 row or when V2 is off.
export function useV2PoolState(row: LaunchRow | null | undefined, chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const poolId = row?.version === 2 ? (row.pool_id as `0x${string}` | null | undefined) : undefined;
  const enabled = !!chain && !!poolId;

  const { data, isLoading, refetch } = useReadContracts({
    contracts:
      chain && poolId
        ? [
            { address: chain.stateView, abi: v4StateViewAbi, functionName: "getSlot0" as const, args: [poolId] as const, chainId: chain.chainId },
            { address: chain.stateView, abi: v4StateViewAbi, functionName: "getLiquidity" as const, args: [poolId] as const, chainId: chain.chainId },
          ]
        : [],
    query: { enabled, refetchInterval: POLL_MS },
  });

  const state = useMemo(() => {
    const slot0 = data?.[0]?.status === "success" ? (data[0].result as readonly [bigint, number, number, number]) : undefined;
    const liquidity = data?.[1]?.status === "success" ? (data[1].result as bigint) : undefined;
    // StateView answers zeros for a pool id the PoolManager has never initialised rather than reverting, and
    // tick 0 would read as a real (and absurd) price, so an uninitialised pool has no state at all.
    if (!slot0 || slot0[0] === 0n) return { tick: undefined, sqrtPriceX96: undefined, liquidity: undefined };
    return { tick: Number(slot0[1]), sqrtPriceX96: slot0[0], liquidity };
  }, [data]);

  return { ...state, isLoading: enabled && isLoading, refetch };
}
