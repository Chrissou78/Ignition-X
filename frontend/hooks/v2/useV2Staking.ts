"use client";

import { useCallback, useMemo } from "react";
import { useAccount, useReadContracts } from "wagmi";
import type { Address } from "viem";
import type { LaunchRow } from "@/lib/api";
import { erc20Abi } from "@/config/abis";
import { getV2Chain, v2Abis } from "@/config/v2";
import { poolKeyFor } from "@/lib/v2/math";
import { waitingFees, type WaitingFees } from "@/lib/v2/staking";
import { stakingErrorMessage, v2CreatorVaultAbi, v2EscrowAbi, v2StakingPoolAbi, type StakingErrorContext } from "@/lib/v2/stakingErrors";
import { useV2Tx, V2TxRevertedError, type V2Write } from "./useV2Tx";

const POLL_MS = 15000;
const ZERO = "0x0000000000000000000000000000000000000000";

// Staking, reward distribution and the creator vault for a V2 launch. Rewards are paid in the pair currency,
// not the launch token, so `earned` and `vaultClaimable` are in the pair's own units (row.pair_decimals).
// `distribute` pays out what the escrow has accumulated for the pool, and anyone may call it.
//
// Every write is simulated before the wallet is asked to sign it, so a call the contracts would refuse
// (StakersPayoutPending on a stake, a vault claim by someone who is not the creator) is explained in a sentence
// instead of costing gas; a call that still reverts once mined is replayed against the block before it for the
// same sentence, as the create and swap flows do. A stake's token approval is for the exact amount and is
// mined before the stake is simulated, since the pool pulls the tokens in the same call.
export function useV2Staking(row: LaunchRow | null | undefined, chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const { address: account } = useAccount();
  const tx = useV2Tx(chainId ?? 0);

  const pool = (row?.version === 2 ? row.staking_pool_address : null) as Address | null | undefined;
  const vault = (row?.version === 2 ? row.creator_vault_address : null) as Address | null | undefined;
  const hasPool = !!pool && pool.toLowerCase() !== ZERO;
  const hasVault = !!vault && vault.toLowerCase() !== ZERO;
  const key = useMemo(() => (chain && row?.version === 2 ? poolKeyFor(row, chain) : undefined), [chain, row]);
  const poolId = (row?.version === 2 ? row.pool_id : null) as `0x${string}` | null | undefined;
  const token = row?.token_address as Address | undefined;

  const ctx = useMemo<StakingErrorContext>(
    () => ({ tokenSymbol: row?.symbol ?? "token", pairSymbol: row?.pair_symbol ?? "pair", pairDecimals: row?.pair_decimals ?? 18 }),
    [row?.symbol, row?.pair_symbol, row?.pair_decimals],
  );

  const contracts = useMemo(() => {
    if (!chain || !hasPool) return [];
    const c = chain.chainId;
    return [
      { address: pool!, abi: v2Abis.stakingPool, functionName: "totalStaked" as const, chainId: c },
      ...(account && token
        ? [
            { address: pool!, abi: v2Abis.stakingPool, functionName: "balanceOf" as const, args: [account] as const, chainId: c },
            { address: pool!, abi: v2Abis.stakingPool, functionName: "earned" as const, args: [account] as const, chainId: c },
            { address: token, abi: erc20Abi, functionName: "balanceOf" as const, args: [account] as const, chainId: c },
          ]
        : []),
    ];
  }, [chain, hasPool, pool, account, token]);
  const { data, refetch: refetchPool } = useReadContracts({ contracts, query: { enabled: contracts.length > 0, refetchInterval: POLL_MS } });

  // A launch with no creator vault (zero address) has nothing to claim there.
  const { data: vaultData, refetch: refetchVault } = useReadContracts({
    contracts:
      chain && hasVault
        ? [
            { address: vault!, abi: v2Abis.creatorVault, functionName: "claimable" as const, chainId: chain.chainId },
            { address: vault!, abi: v2Abis.creatorVault, functionName: "creator" as const, chainId: chain.chainId },
          ]
        : [],
    query: { enabled: !!chain && hasVault, refetchInterval: POLL_MS },
  });

  // What a `distribute` called now would pay: the escrow's booked ledger per destination, the hook's two
  // unbooked ledgers, and the most one buy-back may spend. Read for any V2 launch, since anyone can distribute.
  const { data: feeData, refetch: refetchFees } = useReadContracts({
    contracts:
      chain && poolId
        ? [
            { address: chain.escrow, abi: v2Abis.escrow, functionName: "pending" as const, args: [poolId, 0] as const, chainId: chain.chainId },
            { address: chain.escrow, abi: v2Abis.escrow, functionName: "pending" as const, args: [poolId, 1] as const, chainId: chain.chainId },
            { address: chain.escrow, abi: v2Abis.escrow, functionName: "pending" as const, args: [poolId, 2] as const, chainId: chain.chainId },
            { address: chain.hook, abi: v2Abis.hook, functionName: "owed" as const, args: [poolId, 0] as const, chainId: chain.chainId },
            { address: chain.hook, abi: v2Abis.hook, functionName: "owed" as const, args: [poolId, 1] as const, chainId: chain.chainId },
            { address: chain.escrow, abi: v2Abis.escrow, functionName: "maxBuybackPerCall" as const, args: [poolId] as const, chainId: chain.chainId },
          ]
        : [],
    query: { enabled: !!chain && !!poolId, refetchInterval: POLL_MS },
  });

  const totalStaked = data?.[0]?.status === "success" ? (data[0].result as bigint) : undefined;
  const balance = account && data?.[1]?.status === "success" ? (data[1].result as bigint) : undefined;
  const earned = account && data?.[2]?.status === "success" ? (data[2].result as bigint) : undefined;
  const walletBalance = account && data?.[3]?.status === "success" ? (data[3].result as bigint) : undefined;
  const vaultClaimable = vaultData?.[0]?.status === "success" ? (vaultData[0].result as bigint) : undefined;
  const vaultCreator = vaultData?.[1]?.status === "success" ? (vaultData[1].result as Address) : undefined;

  const waiting = useMemo<WaitingFees | undefined>(() => {
    if (!row || !feeData || feeData.slice(0, 5).some((r) => r.status !== "success")) return undefined;
    const n = (i: number) => feeData[i].result as bigint;
    return waitingFees(row, { pending: [n(0), n(1), n(2)], owedBase: n(3), owedTax: n(4) });
  }, [row, feeData]);
  const maxBuyback = feeData?.[5]?.status === "success" ? (feeData[5].result as bigint) : undefined;

  const refetch = useCallback(() => {
    refetchPool();
    refetchVault();
    refetchFees();
  }, [refetchPool, refetchVault, refetchFees]);

  const readable = useCallback(
    (e: unknown) => new Error(stakingErrorMessage(e, ctx) ?? (e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message?.split("\n")[0] ?? "Transaction failed."),
    [ctx],
  );

  // Simulates a write, sends it, and waits for it. A failure at any point is a readable Error; a send that is
  // mined but reverted is replayed one block earlier for the contract's own reason.
  const checked = useCallback(
    async (label: string, write: V2Write, what: string): Promise<string> => {
      const client = tx.publicClient;
      if (!client || !account) throw new Error("Wallet not connected.");
      const simulate = (blockNumber?: bigint) =>
        client.simulateContract({ ...write, account, ...(blockNumber === undefined ? {} : { blockNumber }) } as Parameters<typeof client.simulateContract>[0]);
      try {
        await simulate();
        return await tx.send(label, write);
      } catch (e) {
        if (e instanceof V2TxRevertedError) {
          try {
            await simulate(e.blockNumber - 1n);
          } catch (replay) {
            const reason = stakingErrorMessage(replay, ctx);
            if (reason) throw new Error(reason);
          }
          throw new Error(`The ${what} reverted on chain (${e.hash.slice(0, 10)}…).`);
        }
        throw readable(e);
      }
    },
    [tx, account, ctx, readable],
  );

  const stake = useCallback(
    (amount: bigint) =>
      tx.run(async () => {
        if (!chain || !hasPool || !row || !account) throw new Error("Wallet not connected.");
        if (amount <= 0n) throw new Error("Enter an amount first.");
        const tokenAddress = row.token_address as Address;
        try {
          const allowance = (await tx.publicClient?.readContract({
            address: tokenAddress, abi: erc20Abi, functionName: "allowance", args: [account, pool!],
          })) as bigint | undefined;
          // Exact amount, receipt before the stake: the pool pulls the tokens inside the stake call.
          if (allowance === undefined || allowance < amount) {
            await tx.send("Approve token for staking", { address: tokenAddress, abi: erc20Abi, functionName: "approve", args: [pool!, amount] });
          }
        } catch (e) {
          throw readable(e);
        }
        const hash = await checked("Stake", { address: pool!, abi: v2StakingPoolAbi, functionName: "stake", args: [amount] }, "stake");
        refetch();
        return hash;
      }),
    [chain, hasPool, row, account, pool, tx, checked, readable, refetch],
  );

  const unstake = useCallback(
    (amount: bigint) =>
      tx.run(async () => {
        if (!hasPool) throw new Error("This token has no staking pool.");
        const hash = await checked("Unstake", { address: pool!, abi: v2StakingPoolAbi, functionName: "unstake", args: [amount] }, "unstake");
        refetch();
        return hash;
      }),
    [hasPool, pool, tx, checked, refetch],
  );

  const claim = useCallback(
    () =>
      tx.run(async () => {
        if (!hasPool) throw new Error("This token has no staking pool.");
        // The pool has two claim overloads; with no arguments the reward goes to the caller.
        const hash = await checked("Claim rewards", { address: pool!, abi: v2StakingPoolAbi, functionName: "claim", args: [] }, "claim");
        refetch();
        return hash;
      }),
    [hasPool, pool, tx, checked, refetch],
  );

  const distribute = useCallback(
    () =>
      tx.run(async () => {
        if (!chain || !key) throw new Error("Ignition X is not available for this token.");
        const hash = await checked("Distribute fees", { address: chain.escrow, abi: v2EscrowAbi, functionName: "distribute", args: [key] }, "distribution");
        refetch();
        return hash;
      }),
    [chain, key, tx, checked, refetch],
  );

  const claimVault = useCallback(
    () =>
      tx.run(async () => {
        if (!hasVault) throw new Error("This token has no creator vault.");
        const hash = await checked("Claim creator fees", { address: vault!, abi: v2CreatorVaultAbi, functionName: "claim", args: [] }, "claim");
        refetch();
        return hash;
      }),
    [hasVault, vault, tx, checked, refetch],
  );

  // One step, and the vault's unclaimed balance goes with it (CreatorVaultV2.setCreator), so the page asks
  // the creator to confirm before calling this.
  const setVaultCreator = useCallback(
    (newCreator: Address) =>
      tx.run(async () => {
        if (!hasVault) throw new Error("This token has no creator vault.");
        const hash = await checked("Hand over vault", { address: vault!, abi: v2CreatorVaultAbi, functionName: "setCreator", args: [newCreator] }, "hand-over");
        refetch();
        return hash;
      }),
    [hasVault, vault, tx, checked, refetch],
  );

  return {
    stake, unstake, claim, distribute, claimVault, setVaultCreator,
    earned, balance, totalStaked, walletBalance, vaultClaimable, vaultCreator, waiting, maxBuyback,
    step: tx.step, isPending: tx.isPending, error: tx.error, reset: tx.reset, refetch,
  };
}
