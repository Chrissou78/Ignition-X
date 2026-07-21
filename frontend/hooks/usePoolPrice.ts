import { useReadContract } from "wagmi";
import { poolAbi } from "@/config/abis";
import { tickToPrice } from "@/lib/uniswapMath";

export function usePoolPrice(
  poolAddress: `0x${string}` | undefined,
  projectTokenIsToken0: boolean,
  chainId?: number
) {
  const { data, isLoading, isError } = useReadContract({
    address: poolAddress,
    abi: poolAbi,
    functionName: "slot0",
    chainId,
    query: {
      enabled: Boolean(poolAddress),
      refetchInterval: 6000,
    },
  });

  if (!data) return { price: null, tick: null, isLoading, isError };

  const [, tick] = data as unknown as [bigint, number];
  const price = tickToPrice(tick, projectTokenIsToken0);

  return { price, tick, isLoading, isError };
}
