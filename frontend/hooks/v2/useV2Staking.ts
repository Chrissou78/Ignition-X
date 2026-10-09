"use client";

import { useCallback, useMemo } from "react";
import { useAccount, useReadContracts } from "wagmi";
import type { Address } from "viem";
import type { LaunchRow } from "@/lib/api";
import { erc20Abi } from "@/config/abis";
import { getV2Chain, v2Abis } from "@/config/v2";
import { poolKeyFor } from "@/lib/v2/math";
import { useV2Tx } from "./useV2Tx";

const POLL_MS = 15000;
const ZERO = "0x0000000000000000000000000000000000000000";

// Staking, reward distribution and the creator vault for a V2 launch. Rewards are paid in the pair currency,
// not the launch token, so `earned` and `vaultClaimable` are in the pair's own units (row.pair_decimals).
// `distribute` pays out what the escrow has accumulated for the pool, and anyone may call it.
export function useV2Staking(row: LaunchRow | null | undefined, chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const { address: account } = useAccount();
  const tx = useV2Tx(chainId ?? 0);

  const pool = (row?.version === 2 ? row.staking_pool_address : null) as Address | null | undefined;
  const vault = (row?.version === 2 ? row.creator_vault_address : null) as Address | null | undefined;
  const hasVault = !!vault && vault.toLowerCase() !== ZERO;
  const key = useMemo(() => (chain && row?.version === 2 ? poolKeyFor(row, chain) : undefined), [chain, row]);

  const contracts = useMemo(() => {
    if (!chain || !pool) return [];
    const c = chain.chainId;
    return [
      { address: pool, abi: v2Abis.stakingPool, functionName: "totalStaked" as const, chainId: c },
      ...(account
        ? [
            { address: pool, abi: v2Abis.stakingPool, functionName: "balanceOf" as const, args: [account] as const, chainId: c },
            { address: pool, abi: v2Abis.stakingPool, functionName: "earned" as const, args: [account] as const, chainId: c },
          ]
        : []),
    ];
  }, [chain, pool, account]);
  const { data, refetch: refetchPool } = useReadContracts({ contracts, query: { enabled: contracts.length > 0, refetchInterval: POLL_MS } });

  // A launch with no creator vault (zero address) has nothing to claim there.
  const { data: vaultData, refetch: refetchVault } = useReadContracts({
    contracts: chain && hasVault ? [{ address: vault!, abi: v2Abis.creatorVault, functionName: "claimable" as const, chainId: chain.chainId }] : [],
    query: { enabled: !!chain && hasVault, refetchInterval: POLL_MS },
  });

  const totalStaked = data?.[0]?.status === "success" ? (data[0].result as bigint) : undefined;
  const balance = account && data?.[1]?.status === "success" ? (data[1].result as bigint) : undefined;
  const earned = account && data?.[2]?.status === "success" ? (data[2].result as bigint) : undefined;
  const vaultClaimable = vaultData?.[0]?.status === "success" ? (vaultData[0].result as bigint) : undefined;

  const refetch = useCallback(() => {
    refetchPool();
    refetchVault();
  }, [refetchPool, refetchVault]);

  const stake = useCallback(
    (amount: bigint) =>
      tx.run(async () => {
        if (!chain || !pool || !row || !account) throw new Error("Wallet not connected.");
        const token = row.token_address as Address;
        const allowance = (await tx.publicClient?.readContract({
          address: token, abi: erc20Abi, functionName: "allowance", args: [account, pool],
        })) as bigint | undefined;
        if (allowance === undefined || allowance < amount) {
          await tx.send("Approve token for staking", { address: token, abi: erc20Abi, functionName: "approve", args: [pool, amount] });
        }
        await tx.send("Stake", { address: pool, abi: v2Abis.stakingPool, functionName: "stake", args: [amount] });
        refetch();
      }),
    [chain, pool, row, account, tx, refetch],
  );

  const unstake = useCallback(
    (amount: bigint) =>
      tx.run(async () => {
        if (!pool) throw new Error("This token has no staking pool.");
        await tx.send("Unstake", { address: pool, abi: v2Abis.stakingPool, functionName: "unstake", args: [amount] });
        refetch();
      }),
    [pool, tx, refetch],
  );

  const claim = useCallback(
    () =>
      tx.run(async () => {
        if (!pool) throw new Error("This token has no staking pool.");
        // The pool has two claim overloads; with no arguments the reward goes to the caller.
        await tx.send("Claim rewards", { address: pool, abi: v2Abis.stakingPool, functionName: "claim", args: [] });
        refetch();
      }),
    [pool, tx, refetch],
  );

  const distribute = useCallback(
    () =>
      tx.run(async () => {
        if (!chain || !key) throw new Error("Ignition X is not available for this token.");
        await tx.send("Distribute", { address: chain.escrow, abi: v2Abis.escrow, functionName: "distribute", args: [key] });
        refetch();
      }),
    [chain, key, tx, refetch],
  );

  const claimVault = useCallback(
    () =>
      tx.run(async () => {
        if (!hasVault) throw new Error("This token has no creator vault.");
        await tx.send("Claim creator fees", { address: vault!, abi: v2Abis.creatorVault, functionName: "claim", args: [] });
        refetch();
      }),
    [hasVault, vault, tx, refetch],
  );

  return {
    stake, unstake, claim, distribute, claimVault,
    earned, balance, totalStaked, vaultClaimable,
    step: tx.step, isPending: tx.isPending, error: tx.error, reset: tx.reset, refetch,
  };
}
