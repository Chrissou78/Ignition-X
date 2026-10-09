"use client";

import { useCallback, useMemo } from "react";
import { zeroAddress, maxUint256, type Address } from "viem";
import type { LaunchRow } from "@/lib/api";
import { erc20Abi, permit2Abi } from "@/config/abis";
import { getV2Chain } from "@/config/v2";
import { encodeV4SwapExactInSingle, universalRouterAbi } from "@/lib/v2/encode";
import { assertSwapParams, permit2NeedsApproval, poolKeyFor, zeroForOneFor } from "@/lib/v2/math";
import { useV2Tx } from "./useV2Tx";

// How long a Permit2 allowance and a swap's deadline stay valid. Short on purpose: the Permit2 allowance is
// for the exact amount being swapped, so it should not outlive the trade the user just signed.
const PERMIT2_EXPIRY_SECONDS = 30 * 60;
const SWAP_DEADLINE_SECONDS = 20 * 60;

// Buy and sell through the Universal Router. A native-ETH input is paid from the call's value. Any ERC-20
// input (the launch token on a sell, USDG or cbBTC on a buy) goes through Permit2: the token is approved to
// Permit2 for the maximum once, and Permit2 then approves the router for this swap's amount and a short
// expiry. Each step is skipped when the on-chain allowance already covers it, and each waits for its receipt.
export function useV2Swap(row: LaunchRow | null | undefined, chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const tx = useV2Tx(chainId ?? 0);
  const key = useMemo(() => (chain && row?.version === 2 ? poolKeyFor(row, chain) : undefined), [chain, row]);

  const swap = useCallback(
    async (side: "buy" | "sell", amountIn: bigint, minOut: bigint) =>
      tx.run(async () => {
        if (!chain || !row || !key) throw new Error("Ignition X is not available for this token.");
        if (!tx.account) throw new Error("Wallet not connected.");
        // Before any approval or send: a zero minimum output would accept any price.
        assertSwapParams({ amountIn, minOut });

        const input = (side === "buy" ? row.pair_currency : row.token_address) as Address;
        const isNative = input.toLowerCase() === zeroAddress;

        if (!isNative) {
          const client = tx.publicClient;
          if (!client) throw new Error("No connection to the chain.");
          const tokenAllowance = (await client.readContract({
            address: input, abi: erc20Abi, functionName: "allowance", args: [tx.account, chain.permit2],
          })) as bigint;
          if (tokenAllowance < amountIn) {
            await tx.send("Approve token for Permit2", { address: input, abi: erc20Abi, functionName: "approve", args: [chain.permit2, maxUint256] });
          }
          const [permitAmount, permitExpiry] = (await client.readContract({
            address: chain.permit2, abi: permit2Abi, functionName: "allowance", args: [tx.account, input, chain.universalRouter],
          })) as readonly [bigint, number, number];
          const now = Math.floor(Date.now() / 1000);
          // Re-approve when the allowance would lapse before the swap's own deadline, not only when it is short.
          if (permit2NeedsApproval({ amount: permitAmount, expiration: permitExpiry }, amountIn, now, SWAP_DEADLINE_SECONDS)) {
            await tx.send("Approve router in Permit2", {
              address: chain.permit2, abi: permit2Abi, functionName: "approve",
              args: [input, chain.universalRouter, amountIn, now + PERMIT2_EXPIRY_SECONDS],
            });
          }
        }

        const { commands, inputs } = encodeV4SwapExactInSingle({
          key,
          zeroForOne: zeroForOneFor(key, row.token_address, side),
          amountIn,
          minOut,
        });
        return tx.send(side === "buy" ? "Buy" : "Sell", {
          address: chain.universalRouter,
          abi: universalRouterAbi,
          functionName: "execute",
          args: [commands, inputs, BigInt(Math.floor(Date.now() / 1000) + SWAP_DEADLINE_SECONDS)],
          value: isNative ? amountIn : 0n,
        });
      }),
    [chain, row, key, tx],
  );

  const buy = useCallback((amountIn: bigint, minOut: bigint) => swap("buy", amountIn, minOut), [swap]);
  const sell = useCallback((amountIn: bigint, minOut: bigint) => swap("sell", amountIn, minOut), [swap]);

  return { buy, sell, step: tx.step, isPending: tx.isPending, error: tx.error, reset: tx.reset };
}
