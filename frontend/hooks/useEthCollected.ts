// hooks/useEthCollected.ts
import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { formatEther } from "viem";
import { erc20Abi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { LaunchListRow } from "@/lib/api";

/// Reads each launch's pool's current WETH balance in one batched multicall.
/// Since the LP position is single-sided and locked, this balance IS the
/// net ETH contributed to date (buys add to it, sells subtract from it).
export function useEthCollected(chain: ChainUiConfig | undefined, launches: LaunchListRow[] | undefined) {
  const contracts = (launches ?? []).map((l) => ({
    address: chain?.wethAddress as `0x${string}`,
    abi: erc20Abi,
    functionName: "balanceOf" as const,
    args: [l.pool_address as `0x${string}`],
    chainId: chain?.chainId,
  }));

  const { data } = useReadContracts({
    contracts,
    query: { enabled: !!chain && !!launches && launches.length > 0 },
  });

  return useMemo(() => {
    const map = new Map<number, number>();
    (launches ?? []).forEach((l, i) => {
      const result = data?.[i];
      const wei = result?.status === "success" ? (result.result as bigint) : 0n;
      map.set(l.id, Number(formatEther(wei)));
    });
    return map;
  }, [launches, data]);
}
