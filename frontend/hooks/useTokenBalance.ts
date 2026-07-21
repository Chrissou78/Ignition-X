import { useAccount, useBalance, useReadContracts } from "wagmi";
import { erc20Abi } from "@/config/abis";
import { TokenListEntry } from "@/hooks/useTokenList";

export function useTokenBalance(token: TokenListEntry | null, chainId?: number): bigint {
  const { address } = useAccount();
  const isNative = !!token?.isNative;

  const nativeBal = useBalance({ address, chainId, query: { enabled: isNative && !!address } });

  const { data: erc20Data } = useReadContracts({
    contracts: token && !isNative
      ? [{ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [address as `0x${string}`], chainId }]
      : [],
    query: { enabled: !isNative && !!token && !!address },
  });

  if (isNative) return nativeBal.data?.value ?? 0n;
  return (erc20Data?.[0]?.result as bigint) ?? 0n;
}
