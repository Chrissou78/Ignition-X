import { useAccount, useBalance, useReadContracts } from "wagmi";
import { erc20Abi } from "@/config/abis";
import { TokenListEntry } from "@/hooks/useTokenList";

// Polls every 5s so a swap/transfer that changes this balance (whether from
// this tab or elsewhere) shows up without needing a manual page refresh —
// wagmi's balance reads have no built-in awareness of when a swap tx confirms.
const BALANCE_POLL_MS = 5000;

export function useTokenBalance(token: TokenListEntry | null, chainId?: number): bigint {
  const { address } = useAccount();
  const isNative = !!token?.isNative;

  const nativeBal = useBalance({
    address, chainId,
    query: { enabled: isNative && !!address, refetchInterval: BALANCE_POLL_MS },
  });

  const { data: erc20Data } = useReadContracts({
    contracts: token && !isNative
      ? [{ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [address as `0x${string}`], chainId }]
      : [],
    query: { enabled: !isNative && !!token && !!address, refetchInterval: BALANCE_POLL_MS },
  });

  if (isNative) return nativeBal.data?.value ?? 0n;
  return (erc20Data?.[0]?.result as bigint) ?? 0n;
}
