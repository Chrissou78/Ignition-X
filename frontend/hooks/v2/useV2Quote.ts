"use client";

import { useEffect, useMemo, useState } from "react";
import { usePublicClient } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import type { LaunchRow } from "@/lib/api";
import { getV2Chain } from "@/config/v2";
import { checkedPoolKey, slippageMinOut, zeroForOneFor } from "@/lib/v2/math";
import { snipeBpsAtBlock } from "@/lib/v2/tokenPage";
import { v2QuoterAbi } from "@/lib/v2/swapErrors";

// Same as V1's panel: the quote trails the typed amount so the RPC is not hit on every keystroke.
const QUOTE_DEBOUNCE_MS = 350;
const MAX_UINT128 = (1n << 128n) - 1n;
// Inside the snipe window the rate steps down every second, so a quote taken there is re-taken this often
// until a quote's own block is past the window.
const SNIPE_REQUOTE_MS = 1000;

export type V2Side = "buy" | "sell";

// An exact-in quote from the V4 Quoter (an eth_call, no gas and no signature). `amountOut` is what the
// Quoter's own swap receives after the hook's fee and any snipe tax, because the Quoter runs the real swap
// through the hook.
//
// The quote is pinned to one block and returns that block's timestamp, so the snipe rate it was taxed at is
// known from chain time (`snipeBps`), not guessed from the browser clock. The Quoter swaps as itself, never
// through an allowlisted router, so inside the window its quote is taxed even for a whitelisted wallet; the
// caller turns it back into the untaxed output with lib/v2/tokenPage.ts untaxedOutput / snipeAwareMinOut.
export function useV2Quote(row: LaunchRow | null | undefined, chainId: number | undefined, side: V2Side, amountIn: bigint) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const client = usePublicClient({ chainId: chain?.chainId });
  const [debounced, setDebounced] = useState(0n);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(amountIn), QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [amountIn]);

  // A key that does not hash to the row's pool id is never quoted; its reason is the quote's error.
  const { key, error: keyMessage } = useMemo(
    () => (chain && row?.version === 2 ? checkedPoolKey(row, chain) : { key: undefined, error: null }),
    [chain, row],
  );
  const keyError = useMemo(() => (keyMessage ? new Error(keyMessage) : null), [keyMessage]);
  const enabled = !!chain && !!client && !!key && !!row && debounced > 0n && debounced <= MAX_UINT128;

  const { data, isFetching, error } = useQuery({
    queryKey: ["v2-quote", chain?.chainId, row?.pool_id, side, debounced.toString()],
    enabled,
    retry: 1,
    queryFn: async () => {
      const block = await client!.getBlock({ blockTag: "latest" });
      const { result } = await client!.simulateContract({
        address: chain!.quoter,
        // With the router, PoolManager and hook errors declared, so a refused quote can be explained.
        abi: v2QuoterAbi,
        functionName: "quoteExactInputSingle",
        args: [{ poolKey: key!, zeroForOne: zeroForOneFor(key!, row!.token_address, side), exactAmount: debounced, hookData: "0x" }],
        blockNumber: block.number,
      });
      const [amountOut, gasEstimate] = result as readonly [bigint, bigint];
      return { amountOut, gasEstimate, blockTimestamp: Number(block.timestamp) };
    },
    // Re-quote while the quote's own block is inside the window, so the panel follows each step down; a quote
    // outside it (or a sell) is never re-taken on a timer.
    refetchInterval: (q) => {
      const d = q.state.data;
      return side === "buy" && row && d && snipeBpsAtBlock(row.timestamp, d.blockTimestamp) > 0 ? SNIPE_REQUOTE_MS : false;
    },
  });

  // A quote for an older amount is not the quote for this one, so callers should not enable the button on it.
  const isStale = debounced !== amountIn;
  const amountOut = data?.amountOut;
  const snipeBps = side === "buy" && row && data ? snipeBpsAtBlock(row.timestamp, data.blockTimestamp) : 0;

  return {
    amountOut,
    gasEstimate: data?.gasEstimate,
    /** Timestamp of the block the quote was taken at (chain time). */
    blockTimestamp: data?.blockTimestamp,
    /** The snipe rate the quote was taxed at, from that block's time; 0 outside the window and for sells. */
    snipeBps,
    // A background re-quote inside the snipe window keeps the last quote usable; only a missing or stale one
    // counts as fetching, so the button does not flicker every second.
    isFetching: (isFetching && !data) || isStale,
    error: keyError ?? (debounced > 0n ? error : null),
    /**
     * The quote less a slippage tolerance in basis points (clamped to 0-10000), with no snipe-tax handling.
     * Undefined while the quote is stale. A buy panel should use snipeAwareMinOut instead.
     */
    minOut: (slippageBps: number): bigint | undefined =>
      amountOut === undefined || isStale ? undefined : slippageMinOut(amountOut, slippageBps),
  };
}
