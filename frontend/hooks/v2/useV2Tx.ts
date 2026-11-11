"use client";

import { useCallback, useState } from "react";
import { useAccount, useConfig, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { getAccount, getCapabilities, sendCalls, waitForCallsStatus } from "wagmi/actions";
import type { Abi, Address, Hex } from "viem";

export type V2Write = {
  address: Address;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
  /** Bytes appended after the encoded call (the launch's banner and extra links, lib/launchExtrasSuffix.ts). */
  dataSuffix?: Hex;
};

/** Thrown when a transaction was mined but reverted; carries what a caller needs to replay it for the reason. */
export class V2TxRevertedError extends Error {
  constructor(public readonly stepLabel: string, public readonly hash: Hex, public readonly blockNumber: bigint) {
    super(`${stepLabel} reverted`);
    this.name = "V2TxRevertedError";
  }
}

// The write-then-wait plumbing the V2 swap and staking hooks share. V1's panels drive each write from its own
// useWriteContract and effects; the V2 flows chain several transactions (approve, then approve, then swap), so
// they are written as one async sequence and each step waits for its receipt before the next is sent.
export function useV2Tx(chainId: number) {
  const { address: account } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const config = useConfig();
  const publicClient = usePublicClient({ chainId });
  const [label, setLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ensureChain = useCallback(async () => {
    // The wallet's chain at call time (not useChainId, which ignores chains outside the wagmi config, and goes stale
    // across the steps of one flow).
    if (getAccount(config).chainId !== chainId) await switchChainAsync({ chainId });
  }, [config, chainId, switchChainAsync]);

  /**
   * Sends one write on the V2 chain and resolves once it is mined, throwing if it reverted. `onHash` is called
   * the moment the wallet has sent it, before the wait, for a caller that must react to "sent" (lock a form,
   * show the hash) and not only to "mined".
   */
  const send = useCallback(
    async (stepLabel: string, w: V2Write, onHash?: (hash: Hex) => void): Promise<Hex> => {
      // Checked before anything is sent: a flow that cannot wait for a receipt must not start, or the next
      // step would go out before the previous one is mined.
      if (!publicClient) throw new Error("No connection to the chain.");
      await ensureChain();
      setLabel(stepLabel);
      const hash = await writeContractAsync({ ...w, chainId } as Parameters<typeof writeContractAsync>[0]);
      onHash?.(hash);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new V2TxRevertedError(stepLabel, hash, receipt.blockNumber);
      return hash;
    },
    [ensureChain, writeContractAsync, chainId, publicClient],
  );

  /**
   * Whether the connected wallet can send several calls as one atomic batch on this chain (EIP-5792): "supported",
   * or "ready" (it will offer to upgrade the account when asked). Any error, or a wallet without the method, is no.
   */
  const canBatch = useCallback(async (): Promise<boolean> => {
    if (!account) return false;
    try {
      const caps = (await getCapabilities(config, { account, chainId })) as { atomic?: { status?: string } };
      return caps?.atomic?.status === "supported" || caps?.atomic?.status === "ready";
    } catch {
      return false;
    }
  }, [config, account, chainId]);

  /**
   * Sends several writes as ONE atomic batch (one wallet confirmation; all or nothing) and resolves once it is
   * mined, throwing if it failed. Only for a wallet canBatch() said yes to. Returns the last call's tx hash.
   */
  const sendBatch = useCallback(
    async (stepLabel: string, writes: V2Write[]): Promise<Hex> => {
      if (!publicClient) throw new Error("No connection to the chain.");
      await ensureChain();
      setLabel(stepLabel);
      const { id } = await sendCalls(config, {
        chainId,
        forceAtomic: true,
        calls: writes.map((w) => ({ to: w.address, abi: w.abi as Abi, functionName: w.functionName, args: w.args, value: w.value })),
      } as Parameters<typeof sendCalls>[1]);
      const result = await waitForCallsStatus(config, { id, timeout: 10 * 60_000 });
      const last = result.receipts?.[result.receipts.length - 1];
      if (result.status !== "success" || !last || last.status !== "success") {
        if (last) throw new V2TxRevertedError(stepLabel, last.transactionHash, last.blockNumber);
        throw new Error(`${stepLabel} failed.`);
      }
      return last.transactionHash;
    },
    [ensureChain, config, chainId, publicClient],
  );

  /** Runs a multi-step flow, tracking the current step and turning a failure into a one-line message. */
  const run = useCallback(async <T,>(flow: () => Promise<T>): Promise<T | undefined> => {
    setError(null);
    try {
      return await flow();
    } catch (e: any) {
      setError(e?.shortMessage ?? e?.message?.split("\n")[0] ?? "Transaction failed.");
      return undefined;
    } finally {
      setLabel(null);
    }
  }, []);

  const reset = useCallback(() => {
    setError(null);
    setLabel(null);
  }, []);

  return { account, publicClient, send, canBatch, sendBatch, run, step: label, error, reset, isPending: label !== null };
}
