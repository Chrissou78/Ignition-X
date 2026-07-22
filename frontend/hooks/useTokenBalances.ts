import { useMemo } from "react";
import { useAccount, useBalance, useReadContracts } from "wagmi";
import { erc20Abi } from "@/config/abis";
import { TokenListEntry } from "@/hooks/useTokenList";

// Batches a balanceOf multicall for every ERC-20 in the list plus one native balance
// read, instead of firing a separate RPC call per row — keeps the dropdown fast even
// as the token list grows.
export function useTokenBalances(tokens: TokenListEntry[], chainId?: number): Record<string, bigint> {
  const { address } = useAccount();
  const nativeToken = tokens.find((t) => t.isNative) ?? null;
  const erc20Tokens = useMemo(() => tokens.filter((t) => !t.isNative), [tokens]);

  // Polls every 5s so balances stay current without a manual page refresh.
  const BALANCE_POLL_MS = 5000;

  const nativeBal = useBalance({
    address, chainId,
    query: { enabled: !!nativeToken && !!address, refetchInterval: BALANCE_POLL_MS },
  });

  const { data: erc20Data } = useReadContracts({
    contracts: address
      ? erc20Tokens.map((t) => ({
          address: t.address,
          abi: erc20Abi,
          functionName: "balanceOf" as const,
          args: [address] as const,
          chainId,
        }))
      : [],
    query: { enabled: !!address && erc20Tokens.length > 0, refetchInterval: BALANCE_POLL_MS },
  });

  return useMemo(() => {
    const map: Record<string, bigint> = {};
    if (nativeToken) map[nativeToken.address.toLowerCase()] = nativeBal.data?.value ?? 0n;
    erc20Tokens.forEach((t, i) => {
      const r = erc20Data?.[i];
      map[t.address.toLowerCase()] = r?.status === "success" ? (r.result as bigint) : 0n;
    });
    return map;
  }, [nativeToken, nativeBal.data, erc20Tokens, erc20Data]);
}
