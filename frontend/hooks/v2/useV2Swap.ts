"use client";

import { useCallback, useMemo } from "react";
import { maxUint160, maxUint256, zeroAddress, type Abi, type Address, type Hex } from "viem";
import type { LaunchRow } from "@/lib/api";
import { erc20Abi, permit2Abi } from "@/config/abis";
import { getV2Chain } from "@/config/v2";
import { encodeV4SwapExactInSingle } from "@/lib/v2/encode";
import { assertSwapParams, checkedPoolKey, permit2NeedsApproval, zeroForOneFor } from "@/lib/v2/math";
import { swapErrorMessage, v2SwapRouterAbi, type SwapErrorContext } from "@/lib/v2/swapErrors";
import { useV2Tx, V2TxRevertedError, type V2Write } from "./useV2Tx";

// How long the router's Permit2 allowance and a swap's deadline stay valid. 30 days, as Uniswap's own app sets
// it: with exact-amount, 30-minute allowances every sell asked for three confirmations (token approval, Permit2
// approval, swap), every time.
const PERMIT2_EXPIRY_SECONDS = 30 * 24 * 60 * 60;
const SWAP_DEADLINE_SECONDS = 20 * 60;

// Buy and sell through the Universal Router. A native-ETH input is paid from the call's value. Any ERC-20
// input (the launch token on a sell, USDG or cbBTC on a buy) goes through Permit2, the way Uniswap's own app does
// it: the token is approved to Permit2 once with no limit, and Permit2 allows the router the full amount for
// 30 days. Permit2 itself only moves tokens for a spender the owner allowed there, so the open approval is to
// Permit2, not to any router. Each step is skipped when the on-chain allowance already covers it, so a token's
// first trade asks for the two approvals and every later one (within the 30 days) is the swap alone. A wallet that batches (EIP-5792 atomic) gets the approvals and the swap as ONE
// confirmation, simulated together first; any other wallet gets them one at a time, each mined before the next.
//
// The swap itself is simulated before the wallet is asked to sign it, so a trade the hook or the router would
// refuse (a partial fill, a price that moved past the slippage floor, an expired Permit2 allowance) is explained
// in a sentence instead of costing gas. A trade that still reverts once mined is replayed against the block
// before it for the same sentence.
export function useV2Swap(row: LaunchRow | null | undefined, chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const tx = useV2Tx(chainId ?? 0);
  // The key is checked to hash to the row's pool id; a mismatch refuses the swap with its reason (checkedPoolKey).
  const { key, error: keyError } = useMemo(
    () => (chain && row?.version === 2 ? checkedPoolKey(row, chain) : { key: undefined, error: null }),
    [chain, row],
  );

  // `route` replaces the single-pool swap with a prebuilt Universal Router call (the swap page's two-pool trades,
  // lib/v2/hopEncode.ts planV4Hop): its own commands, the token it pulls through Permit2 (null for native ETH) and
  // the ETH it sends. The approvals, simulation and error handling are the same.
  const swap = useCallback(
    async (side: "buy" | "sell", amountIn: bigint, minOut: bigint, route?: { commands: Hex; inputs: Hex[]; value: bigint; pullToken: Address | null }) =>
      tx.run(async () => {
        if (keyError) throw new Error(keyError);
        if (!chain || !row || !key) throw new Error("Ignition X is not available for this token.");
        if (!tx.account) throw new Error("Wallet not connected.");
        // Before any approval or send: a zero minimum output would accept any price.
        assertSwapParams({ amountIn, minOut });
        const client = tx.publicClient;
        if (!client) throw new Error("No connection to the chain.");

        const ctx: SwapErrorContext = { side, tokenSymbol: row.symbol, pairSymbol: row.pair_symbol ?? "pair", pairDecimals: row.pair_decimals ?? 18 };
        const readable = (e: unknown) =>
          new Error(swapErrorMessage(e, ctx) ?? (e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message?.split("\n")[0] ?? "Transaction failed.");

        const input = (route ? route.pullToken ?? zeroAddress : side === "buy" ? row.pair_currency : row.token_address) as Address;
        const isNative = input.toLowerCase() === zeroAddress;
        // Set once the swap call is built, so a mined revert can be replayed for its reason.
        let simulate: ((blockNumber?: bigint) => Promise<unknown>) | undefined;

        try {
          // The exact-amount approvals this swap still needs (never unlimited: scanners flag unlimited approvals).
          const approvals: V2Write[] = [];
          if (!isNative) {
            const tokenAllowance = (await client.readContract({
              address: input, abi: erc20Abi, functionName: "allowance", args: [tx.account, chain.permit2],
            })) as bigint;
            if (tokenAllowance < amountIn) {
              approvals.push({ address: input, abi: erc20Abi, functionName: "approve", args: [chain.permit2, maxUint256] });
            }
            const [permitAmount, permitExpiry] = (await client.readContract({
              address: chain.permit2, abi: permit2Abi, functionName: "allowance", args: [tx.account, input, chain.universalRouter],
            })) as readonly [bigint, number, number];
            const now = Math.floor(Date.now() / 1000);
            // Re-approve when the allowance would lapse before the swap's own deadline, not only when it is short.
            if (permit2NeedsApproval({ amount: permitAmount, expiration: permitExpiry }, amountIn, now, SWAP_DEADLINE_SECONDS)) {
              approvals.push({
                address: chain.permit2, abi: permit2Abi, functionName: "approve",
                args: [input, chain.universalRouter, maxUint160, now + PERMIT2_EXPIRY_SECONDS],
              });
            }
          }

          const { commands, inputs } = route ?? encodeV4SwapExactInSingle({
            key,
            zeroForOne: zeroForOneFor(key, row.token_address, side),
            amountIn,
            minOut,
          });
          const write = {
            address: chain.universalRouter,
            abi: v2SwapRouterAbi,
            functionName: "execute" as const,
            args: [commands, inputs, BigInt(Math.floor(Date.now() / 1000) + SWAP_DEADLINE_SECONDS)] as const,
            value: route ? route.value : isNative ? amountIn : 0n,
          };
          const account = tx.account;
          const label = side === "buy" ? "Buy" : "Sell";

          // A wallet that batches (EIP-5792) signs the approvals and the swap once, atomically. The batch is
          // simulated as a whole first (eth_simulateV1): the swap only works after its approvals, so it cannot
          // be simulated alone.
          if (approvals.length > 0 && (await tx.canBatch())) {
            const batch = [...approvals, write as V2Write];
            const calls = batch.map((w) => ({ to: w.address, abi: w.abi as Abi, functionName: w.functionName, args: w.args, value: w.value }));
            simulate = async (blockNumber?: bigint) => {
              const { results } = await client.simulateCalls({ account, calls, ...(blockNumber === undefined ? {} : { blockNumber }) } as Parameters<typeof client.simulateCalls>[0]);
              const failed = (results as readonly { status: string; error?: unknown }[]).find((r) => r.status === "failure");
              if (failed) throw failed.error ?? new Error(`The ${side} would fail.`);
              return results;
            };
            await simulate();
            return await tx.sendBatch(label, batch);
          }

          // Otherwise one transaction at a time, each mined before the next.
          for (const a of approvals) {
            await tx.send(a.address === chain.permit2 ? "Approve router in Permit2" : "Approve token for Permit2", a);
          }
          simulate = (blockNumber?: bigint) =>
            blockNumber === undefined
              ? client.simulateContract({ ...write, account })
              : client.simulateContract({ ...write, account, blockNumber });
          // After the approvals are mined (the router pulls an ERC-20 input through Permit2, so the simulation
          // needs them) and before the wallet prompt.
          await simulate();
          return await tx.send(label, write);
        } catch (e) {
          if (e instanceof V2TxRevertedError && simulate) {
            try {
              await simulate(e.blockNumber - 1n);
            } catch (replay) {
              const reason = swapErrorMessage(replay, ctx);
              if (reason) throw new Error(reason);
            }
            throw new Error(`The ${side} reverted on chain (${e.hash.slice(0, 10)}…).`);
          }
          throw readable(e);
        }
      }),
    [chain, row, key, keyError, tx],
  );

  const buy = useCallback((amountIn: bigint, minOut: bigint) => swap("buy", amountIn, minOut), [swap]);
  const sell = useCallback((amountIn: bigint, minOut: bigint) => swap("sell", amountIn, minOut), [swap]);

  return { buy, sell, route: swap, step: tx.step, isPending: tx.isPending, error: tx.error, reset: tx.reset };
}
