import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { poolAbi } from "@/config/abis";
import { tickToPrice } from "@/lib/uniswapMath";
import { LaunchRow } from "@/lib/api";

const PROJECT_SUPPLY = 1_000_000_000; // matches LaunchFactory.PROJECT_SUPPLY

export interface MarketCapInfo {
  priceWeth: number | null;
  marketCapWeth: number | null;
  marketCapUsd: number | null;
}

export function useTokenMarketCaps(
  chain: ChainUiConfig | undefined,
  launches: LaunchRow[] | undefined,
  wethUsdPrice: number | undefined
) {
  const poolAddresses = useMemo(
    () => (launches ?? []).map((l) => l.pool_address as `0x${string}`),
    [launches]
  );

  const { data: slot0Results } = useReadContracts({
    contracts: chain
      ? poolAddresses.map((addr) => ({
          address: addr,
          abi: poolAbi,
          functionName: "slot0" as const,
        }))
      : [],
    query: { enabled: !!chain && poolAddresses.length > 0, refetchInterval: 15000 },
  });

  // Ground truth for which side of the pool the project token landed on —
  // read directly from the pool contract instead of guessing via address
  // comparison, which was the source of the earlier inverted-price bug.
  const { data: token0Results } = useReadContracts({
    contracts: chain
      ? poolAddresses.map((addr) => ({
          address: addr,
          abi: poolAbi,
          functionName: "token0" as const,
        }))
      : [],
    query: { enabled: !!chain && poolAddresses.length > 0 },
  });

  return useMemo(() => {
    const map = new Map<string, MarketCapInfo>();
    if (!launches) return map;

    launches.forEach((launch, i) => {
      const slot0Result = slot0Results?.[i];
      const token0Result = token0Results?.[i];

      if (slot0Result?.status !== "success" || token0Result?.status !== "success") {
        map.set(launch.token_address.toLowerCase(), { priceWeth: null, marketCapWeth: null, marketCapUsd: null });
        return;
      }

      const [, tick] = slot0Result.result as unknown as [bigint, number];
      const token0 = token0Result.result as string;
      const projectTokenIsToken0 = token0.toLowerCase() === launch.token_address.toLowerCase();

      const priceWeth = tickToPrice(tick, projectTokenIsToken0);
      const marketCapWeth = priceWeth * PROJECT_SUPPLY;
      const marketCapUsd = wethUsdPrice ? marketCapWeth * wethUsdPrice : null;
      map.set(launch.token_address.toLowerCase(), { priceWeth, marketCapWeth, marketCapUsd });
    });

    return map;
  }, [launches, slot0Results, token0Results, wethUsdPrice]);
}
