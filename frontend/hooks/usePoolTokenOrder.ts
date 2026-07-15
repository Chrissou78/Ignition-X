import { useReadContract } from "wagmi";
import { poolAbi } from "@/config/abis";

export function usePoolTokenOrder(poolAddress: `0x${string}` | undefined, tokenAddress: string) {
  const { data: token0, isLoading } = useReadContract({
    address: poolAddress,
    abi: poolAbi,
    functionName: "token0",
    query: { enabled: Boolean(poolAddress) },
  });

  const projectTokenIsToken0 = token0
    ? (token0 as string).toLowerCase() === tokenAddress.toLowerCase()
    : null;

  return { projectTokenIsToken0, isLoading };
}
