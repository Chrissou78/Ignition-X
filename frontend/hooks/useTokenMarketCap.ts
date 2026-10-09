import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { poolAbi } from "@/config/abis";
import { tickToPrice } from "@/lib/uniswapMath";
import { LaunchRow } from "@/lib/api";

const PROJECT_SUPPLY = 1_000_000_000;

export interface MarketCapInfo {
  priceWeth: number | null;
  marketCapWeth: number | null;
  marketCapUsd: number | null;
  tick: number | null;
  projectTokenIsToken0: boolean | null;
}

export function useTokenMarketCaps(
  chain: ChainUiConfig | undefined,
  launches: LaunchRow[] | undefined,
  wethUsdPrice: number | undefined
) {
  // Only rows with a V3 pool contract are read. An Ignition X V2 row has none (its V4 pool is an id inside
  // the PoolManager), and a null address in the multicall would fail the read or, worse, be read as some
  // other contract; such a row simply gets the "unknown" entry below. resultIndex maps each launch to its
  // read, or -1.
  const { poolAddresses, resultIndex } = useMemo(() => {
    const addrs: `0x${string}`[] = [];
    const index = (launches ?? []).map((l) => {
      if (!l.pool_address) return -1;
      addrs.push(l.pool_address as `0x${string}`);
      return addrs.length - 1;
    });
    return { poolAddresses: addrs, resultIndex: index };
  }, [launches]);

  const { data: slot0Results } = useReadContracts({
    contracts: chain
      ? poolAddresses.map((addr) => ({ address: addr, abi: poolAbi, functionName: "slot0" as const, chainId: chain.chainId }))
      : [],
    query: { enabled: !!chain && poolAddresses.length > 0, refetchInterval: 15000 },
  });

  const { data: token0Results } = useReadContracts({
    contracts: chain
      ? poolAddresses.map((addr) => ({ address: addr, abi: poolAbi, functionName: "token0" as const, chainId: chain.chainId }))
      : [],
    query: { enabled: !!chain && poolAddresses.length > 0 },
  });

  return useMemo(() => {
    const map = new Map<string, MarketCapInfo>();
    if (!launches) return map;

    launches.forEach((launch, i) => {
      const slot0Result = resultIndex[i] >= 0 ? slot0Results?.[resultIndex[i]] : undefined;
      const token0Result = resultIndex[i] >= 0 ? token0Results?.[resultIndex[i]] : undefined;

      if (slot0Result?.status !== "success" || token0Result?.status !== "success") {
        map.set(launch.token_address.toLowerCase(), {
          priceWeth: null, marketCapWeth: null, marketCapUsd: null, tick: null, projectTokenIsToken0: null,
        });
        return;
      }

      const [, tick] = slot0Result.result as unknown as [bigint, number];
      const token0 = token0Result.result as string;
      const projectTokenIsToken0 = token0.toLowerCase() === launch.token_address.toLowerCase();

      const priceWeth = tickToPrice(tick, projectTokenIsToken0);
      const marketCapWeth = priceWeth * PROJECT_SUPPLY;
      const marketCapUsd = wethUsdPrice ? marketCapWeth * wethUsdPrice : null;
      map.set(launch.token_address.toLowerCase(), { priceWeth, marketCapWeth, marketCapUsd, tick, projectTokenIsToken0 });
    });

    return map;
  }, [launches, resultIndex, slot0Results, token0Results, wethUsdPrice]);
}
