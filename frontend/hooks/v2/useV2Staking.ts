"use client";

import { useCallback, useMemo } from "react";
import { useAccount, useReadContracts } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { formatUnits, parseEventLogs, type Address, type Hex } from "viem";
import type { LaunchRow } from "@/lib/api";
import { erc20Abi } from "@/config/abis";
import { getV2Chain, v2Abis } from "@/config/v2";
import { checkedPoolKey } from "@/lib/v2/math";
import { usedNearlyAllGas, waitingFees, type WaitingFees } from "@/lib/v2/staking";
import { decodeRevert } from "@/lib/v2/factoryErrors";
import { describeStakingError, stakingErrorMessage, v2CreatorVaultAbi, v2EscrowAbi, v2StakingPoolAbi, type StakingErrorContext } from "@/lib/v2/stakingErrors";
import { useV2Tx, V2TxRevertedError, type V2Write } from "./useV2Tx";
import { setOwnStakePosition } from "@/hooks/useOwnActivity";
import { TOKEN_DECIMALS } from "@/lib/v2/math";

const POLL_MS = 15000;
const ZERO = "0x0000000000000000000000000000000000000000";

// Staking, reward distribution and the creator vault for a V2 launch. Rewards are paid in the pair currency,
// not the launch token, so `earned` and `vaultClaimable` are in the pair's own units (row.pair_decimals).
// `distribute` pays out what the escrow has accumulated for the pool, and anyone may call it.
//
// Every write is simulated before the wallet is asked to sign it, so a call the contracts would refuse
// (StakersPayoutPending on a stake, a vault claim by someone who is not the creator) is explained in a sentence
// instead of costing gas; a call that still reverts once mined is replayed against the block before it for the
// same sentence, as the create and swap flows do. A stake is simulated before anything is approved; only if the
// simulation fails for a short allowance is the token approved (for the exact amount, mined first) and the stake
// simulated again.
export function useV2Staking(row: LaunchRow | null | undefined, chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const { address: account } = useAccount();
  const tx = useV2Tx(chainId ?? 0);
  const queryClient = useQueryClient();

  const pool = (row?.version === 2 ? row.staking_pool_address : null) as Address | null | undefined;
  const vault = (row?.version === 2 ? row.creator_vault_address : null) as Address | null | undefined;
  const hasPool = !!pool && pool.toLowerCase() !== ZERO;
  const hasVault = !!vault && vault.toLowerCase() !== ZERO;
  // Distribute names the pool by its key, checked to hash to the row's pool id (checkedPoolKey).
  const { key, error: keyError } = useMemo(
    () => (chain && row?.version === 2 ? checkedPoolKey(row, chain) : { key: undefined, error: null }),
    [chain, row],
  );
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
  // unbooked ledgers, the destinations they will be booked to, and the most one buy-back may spend. Read for any V2
  // launch, since anyone can distribute. The destinations come from the hook's own config, not the indexed row: a
  // community takeover flips them on chain at once and the indexer follows a little later.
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
            { address: chain.hook, abi: v2Abis.hook, functionName: "config" as const, args: [poolId] as const, chainId: chain.chainId },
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

  const config = feeData?.[6]?.status === "success" ? (feeData[6].result as { baseDest: number; taxDest: number; ctoDone: boolean }) : undefined;
  const waiting = useMemo<WaitingFees | undefined>(() => {
    if (!feeData || !config || feeData.slice(0, 5).some((r) => r.status !== "success")) return undefined;
    const n = (i: number) => feeData[i].result as bigint;
    return waitingFees({ base_dest: Number(config.baseDest), tax_dest: Number(config.taxDest) }, { pending: [n(0), n(1), n(2)], owedBase: n(3), owedTax: n(4) });
  }, [feeData, config]);
  const maxBuyback = feeData?.[5]?.status === "success" ? (feeData[5].result as bigint) : undefined;
  const ctoDone = config?.ctoDone;

  const refetch = useCallback(() => {
    refetchPool();
    refetchVault();
    refetchFees();
  }, [refetchPool, refetchVault, refetchFees]);

  // After the wallet's own stake or unstake: its stake and wallet balance, read from the chain at the receipt's
  // block (never "latest", which a node a block behind would answer from before the transaction), also stand in for
  // the stake page's indexed summary row until the indexer has them (hooks/useOwnActivity.ts, lib/ownStake.ts).
  // Best effort; a failed read only leaves that row to the indexer, as before.
  const recordPosition = useCallback(
    (hash: Hex) => {
      const client = tx.publicClient;
      if (!client || !account || !hasPool || !token || !chain) return;
      const chainId = chain.chainId;
      client
        .getTransactionReceipt({ hash })
        .then((receipt) =>
          Promise.all([
            client.readContract({ address: pool!, abi: v2Abis.stakingPool, functionName: "balanceOf", args: [account], blockNumber: receipt.blockNumber }) as Promise<bigint>,
            client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account], blockNumber: receipt.blockNumber }) as Promise<bigint>,
          ]).then(([staked, wallet]) =>
            setOwnStakePosition(queryClient, chainId, token, {
              wallet: account,
              balance: Number(formatUnits(wallet, TOKEN_DECIMALS)),
              staked: Number(formatUnits(staked, TOKEN_DECIMALS)),
              at: Date.now(),
              txHash: receipt.transactionHash,
              blockNumber: receipt.blockNumber.toString(),
            }),
          ),
        )
        .catch(() => {});
    },
    [tx.publicClient, account, hasPool, pool, token, chain, queryClient],
  );

  const readable = useCallback(
    (e: unknown) => new Error(stakingErrorMessage(e, ctx) ?? (e as { shortMessage?: string })?.shortMessage ?? (e as Error)?.message?.split("\n")[0] ?? "Transaction failed."),
    [ctx],
  );

  // Builds the simulation of a write, for the account on this page; `blockNumber` replays it at an earlier block.
  const simulator = useCallback(
    (write: V2Write) => {
      const client = tx.publicClient;
      if (!client || !account) throw new Error("Wallet not connected.");
      return (blockNumber?: bigint) =>
        client.simulateContract({ ...write, account, ...(blockNumber === undefined ? {} : { blockNumber }) } as Parameters<typeof client.simulateContract>[0]);
    },
    [tx.publicClient, account],
  );

  // Sends an already-simulated write and waits for it. A failure is a readable Error; a send that is mined but
  // reverted is replayed one block earlier for the contract's own reason. If the replay passes (so the revert did
  // not come from the state) and the transaction used nearly all its gas, the escrow's out-of-gas rule is what
  // fired (a wallet's estimate was too low for the payout inside), so the advice is the gas sentence.
  const sendChecked = useCallback(
    async (label: string, write: V2Write, what: string, simulate: (blockNumber?: bigint) => Promise<unknown>): Promise<string> => {
      const client = tx.publicClient;
      try {
        return await tx.send(label, write);
      } catch (e) {
        if (e instanceof V2TxRevertedError) {
          try {
            await simulate(e.blockNumber - 1n);
          } catch (replay) {
            const reason = stakingErrorMessage(replay, ctx);
            if (reason) throw new Error(reason);
          }
          let outOfGas = false;
          try {
            const [receipt, mined] = await Promise.all([client!.getTransactionReceipt({ hash: e.hash }), client!.getTransaction({ hash: e.hash })]);
            outOfGas = usedNearlyAllGas(receipt.gasUsed, mined.gas);
          } catch {
            // The gas figures are a refinement; without them the generic sentence below stands.
          }
          if (outOfGas) throw new Error(describeStakingError("PayoutOutOfGas", [], ctx));
          throw new Error(`The ${what} reverted on chain (${e.hash.slice(0, 10)}…).`);
        }
        throw readable(e);
      }
    },
    [tx, ctx, readable],
  );

  // Simulates a write before the wallet prompt, then sends it.
  const checked = useCallback(
    async (label: string, write: V2Write, what: string): Promise<string> => {
      const simulate = simulator(write);
      try {
        await simulate();
      } catch (e) {
        throw readable(e);
      }
      return sendChecked(label, write, what, simulate);
    },
    [simulator, sendChecked, readable],
  );

  const stake = useCallback(
    (amount: bigint) =>
      tx.run(async () => {
        if (!chain || !hasPool || !row || !account) throw new Error("Wallet not connected.");
        if (amount <= 0n) throw new Error("Enter an amount first.");
        const tokenAddress = row.token_address as Address;
        const write: V2Write = { address: pool!, abi: v2StakingPoolAbi, functionName: "stake", args: [amount] };
        const simulate = simulator(write);
        // Simulated before any approval. The pool harvests and checks that no stakers' payout is left owed before
        // it pulls the tokens, so a blocked payout (StakersPayoutPending) fails here and the user is never asked
        // to approve for a stake that cannot happen. Only a short allowance is fixed by approving.
        try {
          await simulate();
        } catch (e) {
          const r = decodeRevert(e);
          const allowanceShort = r.errorName === "ERC20InsufficientAllowance" || r.errorName === "SafeERC20FailedOperation";
          if (!allowanceShort) throw readable(e);
          const allowance = (await tx.publicClient?.readContract({
            address: tokenAddress, abi: erc20Abi, functionName: "allowance", args: [account, pool!],
          })) as bigint | undefined;
          if (allowance !== undefined && allowance >= amount) throw readable(e);
          try {
            // Exact amount, receipt before the stake: the pool pulls the tokens inside the stake call.
            await tx.send("Approve token for staking", { address: tokenAddress, abi: erc20Abi, functionName: "approve", args: [pool!, amount] });
            await simulate();
          } catch (e2) {
            throw readable(e2);
          }
        }
        const hash = await sendChecked("Stake", write, "stake", simulate);
        refetch();
        recordPosition(hash as Hex);
        return hash;
      }),
    [chain, hasPool, row, account, pool, tx, simulator, sendChecked, readable, refetch, recordPosition],
  );

  const unstake = useCallback(
    (amount: bigint) =>
      tx.run(async () => {
        if (!hasPool) throw new Error("This token has no staking pool.");
        const hash = await checked("Unstake", { address: pool!, abi: v2StakingPoolAbi, functionName: "unstake", args: [amount] }, "unstake");
        refetch();
        recordPosition(hash as Hex);
        return hash;
      }),
    [hasPool, pool, tx, checked, refetch, recordPosition],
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
        if (keyError) throw new Error(keyError);
        if (!chain || !key) throw new Error("Ignition X is not available for this token.");
        const hash = await checked("Distribute fees", { address: chain.escrow, abi: v2EscrowAbi, functionName: "distribute", args: [key] }, "distribution");
        refetch();
        return hash;
      }),
    [chain, key, keyError, tx, checked, refetch],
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

  // The creator's two steps in one press: distribute (which also pays the stakers and the buy-back their shares), then
  // claim the vault. A wallet that batches (EIP-5792) confirms once and gets both or neither; any other confirms the
  // claim after the distribution is mined, and if that second step does not happen the share is simply in the vault.
  // Resolves to what was claimed, from the vault's own event (null when the receipt could not be read).
  const distributeAndClaim = useCallback(
    () =>
      tx.run(async (): Promise<{ claimed: bigint | null }> => {
        if (keyError) throw new Error(keyError);
        if (!chain || !key) throw new Error("Ignition X is not available for this token.");
        if (!hasVault) throw new Error("This token has no creator vault.");
        const client = tx.publicClient;
        if (!client || !account) throw new Error("Wallet not connected.");
        const distributeWrite: V2Write = { address: chain.escrow, abi: v2EscrowAbi, functionName: "distribute", args: [key] };
        const claimWrite: V2Write = { address: vault!, abi: v2CreatorVaultAbi, functionName: "claim", args: [] };
        // Both must pass before anything is signed: a claim by a wallet that is not the vault's creator is refused
        // here, not after the distribution has been paid for.
        const simulate = async (blockNumber?: bigint) => {
          await simulator(distributeWrite)(blockNumber);
          await simulator(claimWrite)(blockNumber);
        };
        try {
          await simulate();
        } catch (e) {
          throw readable(e);
        }

        let hash: string;
        if (await tx.canBatch()) {
          try {
            hash = await tx.sendBatch("Distribute and claim", [distributeWrite, claimWrite]);
          } catch (e) {
            if (e instanceof V2TxRevertedError) throw new Error(`The distribution and claim reverted on chain (${e.hash.slice(0, 10)}…). Nothing was moved.`);
            throw readable(e);
          }
        } else {
          const distributed = await sendChecked("Distribute (1 of 2)", distributeWrite, "distribution", simulator(distributeWrite));
          refetch();
          // The escrow keeps a share it could not pay for a later call, without reverting. Read at the receipt's block,
          // as a node behind it would still say zero; if the read fails the claim goes ahead.
          const inVault = await client
            .getTransactionReceipt({ hash: distributed as Hex })
            .then((r) => client.readContract({ address: vault!, abi: v2Abis.creatorVault, functionName: "claimable", blockNumber: r.blockNumber }) as Promise<bigint>)
            .catch(() => null);
          if (inVault === 0n) throw new Error("The fees were distributed, but the creator's share could not be paid into the vault yet. It is still held for you; try again later.");
          try {
            hash = await sendChecked("Claim (2 of 2)", claimWrite, "claim", simulator(claimWrite));
          } catch (e) {
            throw new Error(`The fees are distributed and your share is in the vault, but it was not claimed: ${(e as Error).message} Claim it from the vault whenever you like.`);
          }
        }
        refetch();
        const claimed = await client
          .getTransactionReceipt({ hash: hash as Hex })
          .then((r) =>
            (parseEventLogs({ abi: v2Abis.creatorVault, eventName: "Claimed", logs: r.logs.filter((l) => l.address.toLowerCase() === vault!.toLowerCase()) }) as unknown as { args: { amount: bigint } }[])
              .reduce((sum, e) => sum + e.args.amount, 0n),
          )
          .catch(() => null);
        return { claimed };
      }),
    [chain, key, keyError, hasVault, vault, account, tx, simulator, sendChecked, readable, refetch],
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
    stake, unstake, claim, distribute, claimVault, distributeAndClaim, setVaultCreator,
    earned, balance, totalStaked, walletBalance, vaultClaimable, vaultCreator, waiting, maxBuyback, ctoDone,
    step: tx.step, isPending: tx.isPending, error: tx.error, reset: tx.reset, refetch,
  };
}
