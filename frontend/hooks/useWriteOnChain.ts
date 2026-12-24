"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MutateOptions } from "@tanstack/react-query";
import type { Abi, ContractFunctionArgs, ContractFunctionName } from "viem";
import { useConfig, useSwitchChain, useWriteContract, type Config } from "wagmi";
import { getAccount, type WriteContractErrorType } from "wagmi/actions";
import type { WriteContractData, WriteContractVariables } from "wagmi/query";
import { REGISTRY } from "@/config/chains.generated";

// The wallet is not switched when the visitor navigates (the nav only shows a hint), so a page can be open on one chain
// while the wallet sits on another. wagmi does NOT fix that for a write: passing `chainId` to a write only makes viem
// throw ChainMismatchError when the wallet is elsewhere (and a typed-data signature is refused by the wallet when its
// chain differs from the domain's). So every write and typed-data signature switches the wallet first, here.

/** Thrown when the wallet did not move to the chain a write needs (the visitor declined, or it cannot switch there).
 *  `shortMessage` is set too, because the callers read `err.shortMessage ?? err.message`. */
export class WalletSwitchError extends Error {
  shortMessage: string;
  constructor(chainName: string, cause?: unknown) {
    const message = `Switch your wallet to ${chainName} to continue.`;
    super(message);
    this.name = "WalletSwitchError";
    this.shortMessage = message;
    this.cause = cause;
  }
}

function chainNameOf(config: Config, chainId: number): string {
  return config.chains.find((c) => c.id === chainId)?.name ?? REGISTRY.find((c) => c.chainId === chainId)?.name ?? `chain ${chainId}`;
}

/** `await ensureChain(id)` resolves once the wallet is on chain `id`: at once when it already is (or no wallet is
 *  connected, or no id was given), otherwise after the wallet's switch prompt is accepted. Rejects with a
 *  WalletSwitchError if the switch is refused. The wallet's chain is read at call time, so a step that follows another
 *  switch never uses a stale one. */
export function useEnsureChain() {
  const config = useConfig();
  const { switchChainAsync } = useSwitchChain();
  return useCallback(
    async (chainId: number | undefined) => {
      if (chainId === undefined) return;
      const account = getAccount(config);
      if (account.status !== "connected" || account.chainId === chainId) return;
      try {
        await switchChainAsync({ chainId });
      } catch (e) {
        throw new WalletSwitchError(chainNameOf(config, chainId), e);
      }
    },
    [config, switchChainAsync],
  );
}

type Writer = ReturnType<typeof useWriteContract>;

// The same call shapes as wagmi's, with `chainId` REQUIRED so a write cannot skip the switch.
type Variables<
  abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, "nonpayable" | "payable">,
  args extends ContractFunctionArgs<abi, "nonpayable" | "payable", functionName>,
  chainId extends number,
> = WriteContractVariables<abi, functionName, args, Config, chainId> & { chainId: chainId };
type Options<
  abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, "nonpayable" | "payable">,
  args extends ContractFunctionArgs<abi, "nonpayable" | "payable", functionName>,
  chainId extends number,
> = MutateOptions<WriteContractData, WriteContractErrorType, WriteContractVariables<abi, functionName, args, Config, chainId, functionName>, unknown>;

export type WriteOnChain = <
  const abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, "nonpayable" | "payable">,
  args extends ContractFunctionArgs<abi, "nonpayable" | "payable", functionName>,
  chainId extends number,
>(
  variables: Variables<abi, functionName, args, chainId>,
  options?: Options<abi, functionName, args, chainId> | undefined,
) => void;

export type WriteOnChainAsync = <
  const abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, "nonpayable" | "payable">,
  args extends ContractFunctionArgs<abi, "nonpayable" | "payable", functionName>,
  chainId extends number,
>(
  variables: Variables<abi, functionName, args, chainId>,
  options?: Options<abi, functionName, args, chainId> | undefined,
) => Promise<WriteContractData>;

export type UseWriteContractOnChainReturn = Omit<Writer, "writeContract" | "writeContractAsync"> & {
  writeContract: WriteOnChain;
  writeContractAsync: WriteOnChainAsync;
};

/** A drop-in for wagmi's useWriteContract (same return value; `chainId` is required in the call): writeContract and
 *  writeContractAsync switch the wallet to the write's `chainId` first.
 *  - While the switch prompt is open, `isPending` / `status` say pending, like a write in flight.
 *  - A second call while one is switching or pending is ignored (writeContract) or rejected (writeContractAsync), so a
 *    double click cannot queue two transactions.
 *  - If the switch is refused, nothing is sent: `error` / `isError` / `status` report "Switch your wallet to {chain} to
 *    continue." (writeContractAsync also rejects with it). */
export function useWriteContractOnChain(parameters?: Parameters<typeof useWriteContract>[0]): UseWriteContractOnChainReturn {
  const ensureChain = useEnsureChain();
  const w = useWriteContract(parameters);
  const { writeContract: write, writeContractAsync: writeAsync, reset: resetWagmi } = w;

  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<WalletSwitchError | null>(null);
  // Set synchronously when a call starts and cleared when it settles: state alone would let two clicks in one tick pass.
  const active = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const begin = useCallback(
    async (chainId: number): Promise<void> => {
      active.current = true;
      setSwitchError(null);
      setSwitching(true);
      try {
        await ensureChain(chainId);
      } catch (e) {
        active.current = false;
        if (mounted.current) setSwitchError(e instanceof WalletSwitchError ? e : new WalletSwitchError(`chain ${chainId}`, e));
        throw e;
      } finally {
        if (mounted.current) setSwitching(false);
      }
    },
    [ensureChain],
  );

  const writeContractAsync = useCallback(
    async (variables: any, options?: any) => {
      if (active.current) {
        // shortMessage so callers that show err.shortMessage say this, not a generic "Transaction failed", while
        // the first transaction carries on.
        throw Object.assign(new Error("A transaction is already in progress."), { shortMessage: "A transaction is already in progress." });
      }
      await begin(variables.chainId);
      try {
        return await writeAsync(variables, options);
      } finally {
        active.current = false;
      }
    },
    [begin, writeAsync],
  );

  const writeContract = useCallback(
    (variables: any, options?: any) => {
      if (active.current) return;
      begin(variables.chainId).then(
        () =>
          write(variables, {
            ...options,
            onSettled: (...a: any[]) => {
              active.current = false;
              options?.onSettled?.(...a);
            },
          }),
        () => {
          // Refused: `begin` already recorded the error, and nothing is sent.
        },
      );
    },
    [begin, write],
  );

  const reset = useCallback(() => {
    // A reset while a write is pending drops that write's onSettled, which is what would clear the guard.
    active.current = false;
    setSwitchError(null);
    resetWagmi();
  }, [resetWagmi]);

  const errorOwn = switchError !== null && !switching && !w.isPending && w.status === "idle";
  return {
    ...w,
    reset,
    writeContract: writeContract as WriteOnChain,
    writeContractAsync: writeContractAsync as WriteOnChainAsync,
    ...(switching
      ? { isPending: true, isIdle: false, isError: false, status: "pending" as const }
      : errorOwn
        ? { isPending: false, isIdle: false, isError: true, status: "error" as const }
        : {}),
    error: (switchError && !w.isPending ? switchError : w.error) as Writer["error"],
  } as UseWriteContractOnChainReturn;
}
