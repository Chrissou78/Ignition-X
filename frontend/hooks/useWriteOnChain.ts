"use client";

import { useCallback } from "react";
import { useConfig, useSwitchChain, useWriteContract } from "wagmi";
import { getAccount } from "wagmi/actions";

// The wallet is not switched when the visitor navigates (the nav only shows a hint), so a page can be open on one chain
// while the wallet sits on another. wagmi does NOT fix that for a write: passing `chainId` to a write only makes viem
// throw ChainMismatchError when the wallet is elsewhere. So every write switches the wallet first, here.

/** `await ensureChain(id)` resolves once the wallet is on chain `id`: at once when it already is (or no wallet is
 *  connected, or no id was given), otherwise after the wallet's switch prompt is accepted. Rejects if the switch is
 *  refused. The wallet's chain is read at call time, so a step that follows another switch never uses a stale one. */
export function useEnsureChain() {
  const config = useConfig();
  const { switchChainAsync } = useSwitchChain();
  return useCallback(
    async (chainId: number | undefined) => {
      if (chainId === undefined) return;
      const account = getAccount(config);
      if (account.status !== "connected" || account.chainId === chainId) return;
      await switchChainAsync({ chainId });
    },
    [config, switchChainAsync],
  );
}

/** A drop-in for wagmi's useWriteContract: same return value, but writeContract / writeContractAsync switch the wallet
 *  to the write's `chainId` first. If the switch is refused, the write still goes through wagmi, so its own
 *  ChainMismatchError lands in `error` / `onError` / the rejected promise instead of nothing happening. */
export function useWriteContractOnChain(parameters?: Parameters<typeof useWriteContract>[0]): ReturnType<typeof useWriteContract> {
  const ensureChain = useEnsureChain();
  const w = useWriteContract(parameters);
  const { writeContract: write, writeContractAsync: writeAsync } = w;

  const writeContractAsync = useCallback(
    async (variables: any, options?: any) => {
      await ensureChain(variables?.chainId);
      return writeAsync(variables, options);
    },
    [ensureChain, writeAsync],
  );
  const writeContract = useCallback(
    (variables: any, options?: any) => {
      ensureChain(variables?.chainId).then(
        () => write(variables, options),
        () => write(variables, options),
      );
    },
    [ensureChain, write],
  );

  return { ...w, writeContract: writeContract as typeof write, writeContractAsync: writeContractAsync as typeof writeAsync };
}
