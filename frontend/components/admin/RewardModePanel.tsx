// frontend/components/admin/RewardModePanel.tsx — shows which reward target a
// launch's LP fees go to, and switches it.
//
// TWO TRANSACTIONS, DELIBERATELY. Switching a launch to a mode it was not
// created with needs a target contract to exist first, and deploying one is
// not the same act as diverting a live fee stream into it. Keeping them apart
// means the second button always does exactly one legible thing — repoint
// position N at address X — instead of "deploy something and also start
// sending money to it", which is not a click anyone should be able to make by
// accident.
//
// Both calls go through LaunchFactory rather than FeeLocker: FeeLocker's
// setStakingPool is onlyOwner and its owner IS the factory, so the factory's
// passthrough is the only path to it from any wallet.
"use client";

import { useState } from "react";
import { useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { zeroAddress } from "viem";
import { launchFactoryAbi, creatorFeeVaultAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { positionMatchesToken } from "@/lib/cto";

const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

export function RewardModePanel({
  chain,
  tokenAddress,
  poolAddress,
  positionId,
  creator,
  ctoAt,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
  poolAddress: `0x${string}` | undefined;
  positionId: number | string | undefined;
  creator: `0x${string}` | undefined;
  /** Set once the community took the project over. A takeover is one-way, so
   *  the switch back to creator fees is disabled below. */
  ctoAt?: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const { isLoading: waiting } = useWaitForTransactionReceipt({ hash: txHash });

  const { data: stakingPool, refetch: refetchPool } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "stakingPoolOf",
    args: [tokenAddress],
    chainId: chain.chainId,
  });
  const { data: vault, refetch: refetchVault } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "creatorFeeVaultOf",
    args: [tokenAddress],
    chainId: chain.chainId,
  });

  const pool = stakingPool && stakingPool !== zeroAddress ? (stakingPool as `0x${string}`) : undefined;
  const vaultAddr = vault && vault !== zeroAddress ? (vault as `0x${string}`) : undefined;

  // The locker THIS factory generation owns, not chain.feeLockerAddress: the
  // position the transactions touch is the one on the locker the factory
  // controls, and a stale configured address would read someone else's.
  const { data: lockerRaw } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "feeLocker",
    chainId: chain.chainId,
  });
  const locker = lockerRaw && lockerRaw !== zeroAddress ? (lockerRaw as `0x${string}`) : undefined;

  // Who is CURRENTLY being paid, read off FeeLocker's position rather than
  // inferred from which mappings are populated — after a switch both exist,
  // and only the position says which one is live.
  const { data: position, refetch: refetchPosition } = useReadContract({
    address: locker,
    abi: [
      {
        type: "function",
        name: "positions",
        stateMutability: "view",
        inputs: [{ name: "", type: "uint256" }],
        outputs: [
          { name: "tokenId", type: "uint256" },
          { name: "projectToken", type: "address" },
          { name: "weth", type: "address" },
          { name: "stakingPool", type: "address" },
          { name: "exists", type: "bool" },
          { name: "totalTokenBurned", type: "uint256" },
          { name: "burnCount", type: "uint256" },
          { name: "totalTokenClaimedToStaking", type: "uint256" },
          { name: "totalWethClaimedToStaking", type: "uint256" },
          { name: "totalWethClaimedToPlatform", type: "uint256" },
          { name: "claimCount", type: "uint256" },
        ],
      },
    ] as const,
    functionName: "positions",
    args: positionId !== undefined ? [BigInt(positionId)] : undefined,
    chainId: chain.chainId,
    query: { enabled: positionId !== undefined && Boolean(locker) },
  });

  // SAFETY: position ids are only unique within one factory generation, so a
  // launch's stored position_id can name ANOTHER token's position on this
  // locker. Deploying and switching both act on that position, so they stay
  // disabled unless it is verifiably this token's — and until it has loaded.
  const positionTuple = position as readonly unknown[] | undefined;
  const positionIsOurs = Boolean(positionTuple && positionMatchesToken(String(positionTuple[1]), tokenAddress));
  const positionMismatch = Boolean(positionTuple) && !positionIsOurs;

  const activeTarget = positionIsOurs ? (positionTuple![3] as `0x${string}`) : undefined;
  const isCreatorMode = Boolean(activeTarget && vaultAddr && activeTarget.toLowerCase() === vaultAddr.toLowerCase());
  const isStakingMode = Boolean(activeTarget && pool && activeTarget.toLowerCase() === pool.toLowerCase());

  const { data: vaultCreator } = useReadContract({
    address: vaultAddr,
    abi: creatorFeeVaultAbi,
    functionName: "creator",
    chainId: chain.chainId,
    query: { enabled: Boolean(vaultAddr) },
  });

  const refresh = () => {
    refetchPool();
    refetchVault();
    refetchPosition();
    setTxHash(undefined);
  };

  async function run(fn: () => Promise<`0x${string}`>) {
    setError(null);
    try {
      setTxHash(await fn());
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  const busy = isPending || waiting;

  // Missing counterpart for the mode we'd switch TO.
  // After a community takeover the fees belong to stakers for good: switching
  // to the creator vault would hand them back to the project's old owner. The
  // staking-pool direction stays open (it is what a takeover itself does).
  const blockedByCto = Boolean(ctoAt) && !isCreatorMode;
  // Deploying a vault is the first half of that same move (it sets
  // creatorFeeVaultOf), so it is closed on a CTO project too.
  const needsDeploy = (isCreatorMode ? !pool : !vaultAddr) && !blockedByCto;
  const switchTarget = isCreatorMode ? pool : vaultAddr;

  return (
    <div className="border border-line rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted uppercase tracking-wide font-bold">LP fee destination</span>
        <span
          className={`text-[10px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 border ${
            isCreatorMode
              ? "text-gold-lite border-gold/40 bg-gold/10"
              : isStakingMode
                ? "text-ignite border-ignite/45 bg-ignite/[0.08]"
                : "text-muted border-line"
          }`}
        >
          {isCreatorMode ? "Creator fees" : isStakingMode ? "Staking pool" : "Unknown"}
        </span>
      </div>

      <div className="text-[11px] text-muted space-y-0.5 font-mono">
        <div>active target: {short(activeTarget)}</div>
        <div>staking pool: {short(pool) || "not deployed"}</div>
        <div>creator vault: {short(vaultAddr) || "not deployed"}</div>
        {vaultAddr && <div>vault creator: {short(vaultCreator as string | undefined)}</div>}
      </div>

      {/* Neither address matches the live target. Says so rather than guessing
          — the position may have been repointed at something this factory did
          not deploy, and a wrong label here would be worse than no label. */}
      {activeTarget && !isCreatorMode && !isStakingMode && (
        <p className="text-[11px] text-red-400">
          The live target matches neither known contract. Do not switch without checking what
          this position is actually pointed at.
        </p>
      )}

      {positionMismatch && (
        <p className="text-[11px] text-red-400">
          This launch&rsquo;s position belongs to a different token — handle this manually.
        </p>
      )}

      <div className="flex flex-wrap gap-2 pt-1">
        {needsDeploy && (
          <button
            disabled={busy || !positionIsOurs || !poolAddress || positionId === undefined || (!isCreatorMode && !creator)}
            onClick={() =>
              run(() =>
                writeContractAsync({
                  address: chain.factoryAddress,
                  abi: launchFactoryAbi,
                  functionName: "deployRewardTargetFor",
                  args: [
                    tokenAddress,
                    poolAddress!,
                    BigInt(positionId!),
                    !isCreatorMode, // deploy the mode we are NOT currently in
                    (creator ?? zeroAddress) as `0x${string}`,
                  ],
                  chainId: chain.chainId,
                })
              )
            }
            className="text-[11px] font-bold text-ignite hover:underline disabled:opacity-40"
          >
            {busy ? "Confirm…" : `1. Deploy ${isCreatorMode ? "staking pool" : "creator vault"}`}
          </button>
        )}

        <button
          disabled={busy || !positionIsOurs || !switchTarget || positionId === undefined || blockedByCto}
          onClick={() =>
            run(() =>
              writeContractAsync({
                address: chain.factoryAddress,
                abi: launchFactoryAbi,
                functionName: "setPositionRewardTarget",
                args: [BigInt(positionId!), switchTarget!],
                chainId: chain.chainId,
              })
            )
          }
          className="text-[11px] font-bold text-gold-lite hover:underline disabled:opacity-40"
          title={switchTarget ? `Repoint position ${positionId} at ${switchTarget}` : "Deploy the target first"}
        >
          {busy ? "Confirm…" : `${needsDeploy ? "2. " : ""}Switch to ${isCreatorMode ? "staking pool" : "creator fees"}`}
        </button>

        {blockedByCto && <span className="text-[11px] text-gold-lite self-center">CTO — fees stay with stakers.</span>}

        <button onClick={refresh} className="text-[11px] text-muted hover:underline">
          Refresh
        </button>
      </div>

      {/* The consequence, not the mechanism: fees already banked in a vault
          stay claimable by the creator after a switch away from it, because
          repointing only changes where FUTURE collections go. */}
      <p className="text-[10px] text-muted leading-relaxed">
        Switching only redirects future fee collections. Anything already banked in the
        creator vault stays claimable by the creator, and a staking pool keeps whatever it
        has already distributed.
      </p>

      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </div>
  );
}
