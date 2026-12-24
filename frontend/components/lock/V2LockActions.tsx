"use client";

// components/lock/V2LockActions.tsx — the body of a "My locks" row for a lock held by TokenLockerV2: yield per
// currency (a V2 token's pair currency can be ETH, USDG, …), anything owed, and claim / unlock / withdraw-owed.
// Split out of the lock page so the page does not grow; the V1 row keeps its own WETH + token display there.
import { useMemo, useState } from "react";
import { zeroAddress } from "viem";
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { ChainUiConfig } from "@/config/chains";
import { erc20Abi } from "@/config/abis";
import { v2Abis } from "@/config/v2.generated";
import { TokenLockRow } from "@/lib/tokenLockerApi";
import { formatTokenAmount } from "@/lib/format";
import { lockerTxProblem, RECEIPT_TIMEOUT_MS } from "@/lib/lockerErrors";
import { Button } from "@/components/ui/Button";

type CurrencyAmounts = readonly [currencies: readonly `0x${string}`[], amounts: readonly bigint[]];
export type Action = "unlock" | "claimRewards" | "withdrawOwed";
const ACTION_WORDS: Record<Action, { doing: string; failed: string }> = {
  unlock: { doing: "Unlocking…", failed: "unlock" },
  claimRewards: { doing: "Claiming…", failed: "claim" },
  withdrawOwed: { doing: "Withdrawing…", failed: "withdrawal" },
};

export function V2LockActions({
  chain, locker, lock, isUnlockable, onChanged,
}: {
  chain: ChainUiConfig;
  locker: `0x${string}`;
  lock: TokenLockRow;
  isUnlockable: boolean;
  // Told which action just confirmed, so the page can show an unlock at once instead of waiting for the indexer.
  onChanged: (action: Action) => void;
}) {
  const { address: sender } = useAccount();
  const publicClient = usePublicClient({ chainId: chain.chainId });
  const { writeContractAsync } = useWriteContractOnChain();
  const lockId = BigInt(lock.lock_id);
  const isOwner = Boolean(sender && sender.toLowerCase() === lock.owner.toLowerCase());

  const pendingQuery = useReadContract({
    address: locker, abi: v2Abis.tokenLockerV2, functionName: "pendingRewards", args: [lockId], chainId: chain.chainId,
    query: { enabled: !lock.withdrawn },
  });
  // Rewards the contract could not pay at unlock/claim time are recorded as owed and stay claimable until withdrawn.
  const owedQuery = useReadContract({
    address: locker, abi: v2Abis.tokenLockerV2, functionName: "owedOf", args: [lockId], chainId: chain.chainId,
  });

  const nonZero = (data: unknown): Array<{ currency: `0x${string}`; amount: bigint }> => {
    const d = data as CurrencyAmounts | undefined;
    if (!d) return [];
    return d[0].map((currency, i) => ({ currency, amount: d[1][i] })).filter((x) => x.amount > 0n);
  };
  const pending = nonZero(pendingQuery.data);
  const owed = nonZero(owedQuery.data);

  // What the owner has actually received so far, per currency. Keys other than addresses (the indexer's own
  // bookkeeping marker) are ignored; a missing key means zero.
  const received = useMemo(
    () =>
      Object.entries(lock.rewards_claimed ?? {})
        .filter(([k]) => /^0x[0-9a-fA-F]{40}$/.test(k))
        .map(([k, v]) => {
          try { return { currency: k as `0x${string}`, amount: BigInt(v) }; } catch { return { currency: k as `0x${string}`, amount: 0n }; }
        })
        .filter((x) => x.amount > 0n),
    [lock.rewards_claimed],
  );

  // symbol()/decimals() for every non-native currency shown. Native ETH (the chain's native currency) is the zero address.
  const erc20Currencies = useMemo(() => {
    const set = new Set<string>();
    for (const x of [...pending, ...owed, ...received]) if (x.currency.toLowerCase() !== zeroAddress) set.add(x.currency.toLowerCase());
    return [...set] as `0x${string}`[];
  }, [pending, owed, received]);
  const metaQuery = useReadContracts({
    contracts: erc20Currencies.flatMap((c) => [
      { address: c, abi: erc20Abi, functionName: "symbol" as const, chainId: chain.chainId },
      { address: c, abi: erc20Abi, functionName: "decimals" as const, chainId: chain.chainId },
    ]),
    query: { enabled: erc20Currencies.length > 0 },
  });
  const describe = (currency: `0x${string}`, amount: bigint): string => {
    if (currency.toLowerCase() === zeroAddress) return `${formatTokenAmount(amount, 18)} ${chain.nativeCurrencyLabel}`;
    const i = erc20Currencies.indexOf(currency.toLowerCase() as `0x${string}`);
    const symbol = (metaQuery.data?.[i * 2]?.result as string | undefined) ?? `${currency.slice(0, 6)}…`;
    const decimals = metaQuery.data?.[i * 2 + 1]?.result as number | undefined;
    // Never guess the decimals: a 6-decimal token (USDG) would show 1e12x too small until its metadata loads.
    if (decimals === undefined) return `… ${symbol}`;
    return `${formatTokenAmount(amount, decimals)} ${symbol}`;
  };
  const list = (xs: Array<{ currency: `0x${string}`; amount: bigint }>) => xs.map((x) => describe(x.currency, x.amount)).join(" + ");

  const [busy, setBusy] = useState<{ action: Action; stage: "checking" | "wallet" | "mining" } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Simulated before the wallet opens, receipt awaited on this chain with a time limit — same as creating a lock.
  async function run(action: Action) {
    if (!publicClient || !sender) return;
    setError(null);
    setBusy({ action, stage: "checking" });
    try {
      const request = { address: locker, abi: v2Abis.tokenLockerV2, functionName: action, args: [lockId], chainId: chain.chainId } as const;
      await publicClient.simulateContract({ ...request, account: sender });
      setBusy({ action, stage: "wallet" });
      const hash = await writeContractAsync(request);
      setBusy({ action, stage: "mining" });
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (r.status !== "success") throw new Error(`The ${ACTION_WORDS[action].failed} reverted on chain.`);
      pendingQuery.refetch();
      owedQuery.refetch();
      onChanged(action);
    } catch (err: any) {
      setError(lockerTxProblem(err, ACTION_WORDS[action].failed));
    } finally {
      setBusy(null);
    }
  }
  const label = (action: Action, idle: string) =>
    busy?.action !== action ? idle : busy.stage === "checking" ? "Checking…" : busy.stage === "wallet" ? "Confirm in your wallet…" : ACTION_WORDS[action].doing;

  return (
    <>
      {!lock.withdrawn && pending.length > 0 && (
        <p className="text-xs text-muted">Pending: {list(pending)} (after the 10% fee)</p>
      )}
      {received.length > 0 && <p className="text-xs text-muted">Received in rewards: {list(received)}.</p>}
      {owed.length > 0 && (
        <p className="text-xs text-amber-400">
          Owed to you: {list(owed)} — these could not be paid out when due and are held for you to withdraw.
        </p>
      )}
      {(!lock.withdrawn || owed.length > 0) && (
        <div className="flex gap-2 flex-wrap">
          {!lock.withdrawn && (
            <Button variant="ghost" onClick={() => run("unlock")} disabled={!isUnlockable || !isOwner || busy !== null}>
              {label("unlock", "Unlock")}
            </Button>
          )}
          {/* Rewards can be taken WITHOUT unlocking — the principal stays locked and staked. Only offered when
              there is something to claim, since claimRewards reverts on zero. */}
          {!lock.withdrawn && pending.length > 0 && (
            <Button variant="ghost" onClick={() => run("claimRewards")} disabled={!isOwner || busy !== null}>
              {label("claimRewards", "Claim rewards")}
            </Button>
          )}
          {owed.length > 0 && (
            <Button variant="ghost" onClick={() => run("withdrawOwed")} disabled={!isOwner || busy !== null}>
              {label("withdrawOwed", "Withdraw owed")}
            </Button>
          )}
        </div>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </>
  );
}
