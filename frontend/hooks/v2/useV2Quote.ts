"use client";

import { useEffect, useMemo, useState } from "react";
import { useReadContract } from "wagmi";
import type { LaunchRow } from "@/lib/api";
import { getV2Chain } from "@/config/v2";
import { poolKeyFor, slippageMinOut, zeroForOneFor } from "@/lib/v2/math";
import { v2QuoterAbi } from "@/lib/v2/swapErrors";

// Same as V1's panel: the quote trails the typed amount so the RPC is not hit on every keystroke.
const QUOTE_DEBOUNCE_MS = 350;
const MAX_UINT128 = (1n << 128n) - 1n;

export type V2Side = "buy" | "sell";

// An exact-in quote from the V4 Quoter (an eth_call, no gas and no signature). `amountOut` is what the
// trader receives after the hook's fee and any snipe tax, because the Quoter runs the real swap through the
// hook, and it is what the swap fills at, so it is the right base for the slippage floor.
export function useV2Quote(row: LaunchRow | null | undefined, chainId: number | undefined, side: V2Side, amountIn: bigint) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const [debounced, setDebounced] = useState(0n);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(amountIn), QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [amountIn]);

  const key = useMemo(() => (chain && row?.version === 2 ? poolKeyFor(row, chain) : undefined), [chain, row]);

  const { data, isFetching, error } = useReadContract({
    address: chain?.quoter,
    // With the router, PoolManager and hook errors declared, so a refused quote can be explained.
    abi: v2QuoterAbi,
    functionName: "quoteExactInputSingle",
    args:
      key && row
        ? [{ poolKey: key, zeroForOne: zeroForOneFor(key, row.token_address, side), exactAmount: debounced, hookData: "0x" }]
        : undefined,
    chainId: chain?.chainId,
    query: { enabled: !!chain && !!key && debounced > 0n && debounced <= MAX_UINT128 },
  });

  const [amountOut, gasEstimate] = (data as readonly [bigint, bigint] | undefined) ?? [undefined, undefined];
  // A quote for an older amount is not the quote for this one, so callers should not enable the button on it.
  const isStale = debounced !== amountIn;

  return {
    amountOut,
    gasEstimate,
    isFetching: isFetching || isStale,
    error: debounced > 0n ? error : null,
    /**
     * The quote less a slippage tolerance in basis points (clamped to 0-10000): the `minOut` to sign. Undefined
     * while the quote is stale, so a floor derived from an older amount is never signed for a new one.
     */
    minOut: (slippageBps: number): bigint | undefined =>
      amountOut === undefined || isStale ? undefined : slippageMinOut(amountOut, slippageBps),
  };
}
