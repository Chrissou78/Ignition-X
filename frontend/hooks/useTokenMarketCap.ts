import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { factoryAbi, poolAbi } from "@/config/abis";
import { sqrtPriceX96ToPrice } from "@/lib/uniswapMath";
import { LaunchRow } from "@/lib/api";

const PROJECT_SUPPLY = 1_000_000_000; // matches LaunchFactory.PROJECT_SUPPLY (fixed, every launch mints this)
const POOL_FEE = 10000; // matches LaunchFactory.POOL_FEE — the only tier launched tokens ever get seeded at

export interface MarketCapInfo {
  priceWeth: number | null;
  marketCapWeth: number | null;
  marketCapUsd: number | null;
}

// Batches a live slot0 read per launch's pool (address already known from the
// launches table — no factory lookup needed) and derives MC = price * fixed
// supply. wethUsdPrice is optional; without it the USD figure is simply omitted
// rather than guessed at, consistent with how the swap page already treats
// missing Dexscreener data as "no $ figure" rather than a stale fallback.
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

  return useMemo(() => {
    const map = new Map<string, MarketCapInfo>();
    if (!launches) return map;

    launches.forEach((launch, i) => {
      const result = slot0Results?.[i];
      if (result?.status !== "success") {
        map.set(launch.token_address.toLowerCase(), { priceWeth: null, marketCapWeth: null, marketCapUsd: null });
        return;
      }
      const [sqrtPriceX96] = result.result as unknown as [bigint, number];
      // Every launch mints the project token at address `token_address`; whichever
      // side of the pool it landed on (token0 vs token1) was decided at creation
      // time by simple address ordering, same comparison LaunchFactory itself uses.
      const projectTokenIsToken0 = BigInt(launch.token_address) < BigInt(chain!.wethAddress);
      const priceWeth = sqrtPriceX96ToPrice(sqrtPriceX96, projectTokenIsToken0);
      const marketCapWeth = priceWeth * PROJECT_SUPPLY;
      const marketCapUsd = wethUsdPrice ? marketCapWeth * wethUsdPrice : null;
      map.set(launch.token_address.toLowerCase(), { priceWeth, marketCapWeth, marketCapUsd });
    });

    return map;
  }, [launches, slot0Results, wethUsdPrice]);
}
