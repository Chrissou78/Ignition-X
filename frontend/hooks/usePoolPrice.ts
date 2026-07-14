import { useReadContract } from "wagmi";
import { poolAbi } from "@/config/abis";
import { sqrtPriceX96ToPrice } from "@/lib/uniswapMath";

export function usePoolPrice(
  poolAddress: `0x${string}` | undefined,
  projectTokenIsToken0: boolean
) {
  const { data, isLoading, isError } = useReadContract({
    address: poolAddress,
    abi: poolAbi,
    functionName: "slot0",
    query: {
      enabled: Boolean(poolAddress), // don't fire the read until we have a real address
      refetchInterval: 6000,
    },
  });

  if (!data) return { price: null, tick: null, isLoading, isError };

  const [sqrtPriceX96, tick] = data as unknown as [bigint, number];
  const price = sqrtPriceX96ToPrice(sqrtPriceX96, projectTokenIsToken0);

  return { price, tick, isLoading, isError };
}
