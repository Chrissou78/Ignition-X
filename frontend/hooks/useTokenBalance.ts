import { useAccount, useBalance, useReadContracts } from "wagmi";
import { erc20Abi } from "@/config/abis";
import { TokenListEntry } from "@/hooks/useTokenList";

// Polls every 5s so a swap/transfer that changes this balance (whether from
// this tab or elsewhere) shows up without needing a manual page refresh —
// wagmi's balance reads have no built-in awareness of when a swap tx confirms.
const BALANCE_POLL_MS = 5000;

export interface TokenBalanceResult {
  value: bigint;
  // Lets a caller force an immediate re-read instead of waiting up to
  // BALANCE_POLL_MS — e.g. right after a swap's tx confirms, so the
  // receiving side doesn't sit on a stale balance for however long is left
  // on the poll interval. wagmi dedupes identical queries (same address/
  // token/chainId) across every component calling this hook, so refetching
  // from one call site (even one that doesn't itself render the balance)
  // still updates every other place reading the same underlying query.
  refetch: () => void;
}

export function useTokenBalance(token: TokenListEntry | null, chainId?: number): TokenBalanceResult {
  const { address } = useAccount();
  const isNative = !!token?.isNative;

  const nativeBal = useBalance({
    address, chainId,
    query: { enabled: isNative && !!address, refetchInterval: BALANCE_POLL_MS },
  });

  const { data: erc20Data, refetch: refetchErc20 } = useReadContracts({
    contracts: token && !isNative
      ? [{ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [address as `0x${string}`], chainId }]
      : [],
    query: { enabled: !isNative && !!token && !!address, refetchInterval: BALANCE_POLL_MS },
  });

  const value = isNative ? nativeBal.data?.value ?? 0n : ((erc20Data?.[0]?.result as bigint) ?? 0n);
  const refetch = isNative ? () => nativeBal.refetch() : () => refetchErc20();
  return { value, refetch };
}
