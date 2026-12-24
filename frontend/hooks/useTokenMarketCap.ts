import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useReadContracts } from "wagmi";
import { zeroAddress } from "viem";
import { supabase } from "@/lib/supabase";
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

  // The pool's price from the last trade the indexer recorded, for when the browser cannot read the pool itself: the
  // chain's public RPC refusing (429) or unreachable from the visitor's network (a DNS filter blocking the chain's
  // domain). Without it every V1 card showed no market cap while V2 cards, priced from the indexer, still did.
  const v1Ids = useMemo(() => (launches ?? []).filter((l) => l.pool_address).map((l) => l.id), [launches]);
  const { data: lastTicks } = useQuery({
    queryKey: ["v1LastTicks", chain?.chainId, v1Ids.join(",")],
    queryFn: async () => {
      const rows = await Promise.all(
        v1Ids.map(async (id) => {
          const { data, error } = await supabase
            .from("swaps")
            .select("tick")
            .eq("launch_id", id)
            .order("block_number", { ascending: false })
            .order("log_index", { ascending: false })
            .limit(1);
          if (error) throw error;
          const tick = data?.[0]?.tick;
          return [id, typeof tick === "number" ? tick : null] as const;
        }),
      );
      return new Map<number, number | null>(rows);
    },
    enabled: !!chain && v1Ids.length > 0,
    staleTime: 30000,
    refetchInterval: 30000,
  });

  return useMemo(() => {
    const map = new Map<string, MarketCapInfo>();
    if (!launches) return map;

    launches.forEach((launch, i) => {
      const slot0Result = resultIndex[i] >= 0 ? slot0Results?.[resultIndex[i]] : undefined;
      const token0Result = resultIndex[i] >= 0 ? token0Results?.[resultIndex[i]] : undefined;

      let tick: number;
      let projectTokenIsToken0: boolean;
      if (slot0Result?.status === "success" && token0Result?.status === "success") {
        tick = (slot0Result.result as unknown as [bigint, number])[1];
        projectTokenIsToken0 = (token0Result.result as string).toLowerCase() === launch.token_address.toLowerCase();
      } else {
        const indexed = lastTicks?.get(launch.id);
        if (indexed == null || !chain) {
          map.set(launch.token_address.toLowerCase(), {
            priceWeth: null, marketCapWeth: null, marketCapUsd: null, tick: null, projectTokenIsToken0: null,
          });
          return;
        }
        tick = indexed;
        // A pool's token0 is the lower address. A V1 launch pairs with WETH unless it recorded another pair token.
        const pair = launch.pair_currency && launch.pair_currency.toLowerCase() !== zeroAddress ? launch.pair_currency : chain.wethAddress;
        projectTokenIsToken0 = launch.token_address.toLowerCase() < pair.toLowerCase();
      }

      const priceWeth = tickToPrice(tick, projectTokenIsToken0);
      const marketCapWeth = priceWeth * PROJECT_SUPPLY;
      const marketCapUsd = wethUsdPrice ? marketCapWeth * wethUsdPrice : null;
      map.set(launch.token_address.toLowerCase(), { priceWeth, marketCapWeth, marketCapUsd, tick, projectTokenIsToken0 });
    });

    return map;
  }, [launches, resultIndex, slot0Results, token0Results, lastTicks, chain, wethUsdPrice]);
}
