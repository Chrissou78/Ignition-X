// components/token/ClaimFeesPanel.tsx
"use client";

import { useEffect } from "react";
import { useWriteContract, useWaitForTransactionReceipt, useReadContract } from "wagmi";
import { Gift, Check } from "lucide-react";
import { feeLockerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { usePendingFees } from "@/hooks/usePendingFees";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { formatTokenAmount, formatNumber } from "@/lib/format";

export function ClaimFeesPanel({
  chain,
  positionId,
  symbol,
  decimals = 18,
  projectTokenIsToken0,
}: {
  chain: ChainUiConfig;
  positionId: bigint | number | undefined;
  symbol: string;
  decimals?: number;
  projectTokenIsToken0: boolean | null;
}) {
  const feeLockerAddress = chain.feeLockerAddress;

  // Normalize once — every downstream read/write needs a plain bigint,
  // not the wider bigint|number|undefined union the prop is typed as.
  const positionIdBigInt = positionId !== undefined ? BigInt(positionId) : undefined;

  const { pendingToken, pendingWeth, refetch: refetchPending } = usePendingFees(
    chain,
    positionIdBigInt,
    projectTokenIsToken0
  );

  const { data: statsRaw, refetch: refetchStats } = useReadContract({
    address: feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "getPositionStats",
    args: positionIdBigInt !== undefined ? [positionIdBigInt] : undefined,
    chainId: chain.chainId,
    query: { enabled: positionIdBigInt !== undefined },
  });

  // Field order confirmed against FeeLocker.sol tests (22/22 passing):
  // claimCount, burnCount, totalTokenBurned, totalTokenClaimedToStaking,
  // totalWethClaimedToStaking, totalWethClaimedToPlatform.
  const stats = statsRaw
    ? {
        claimCount: Number((statsRaw as any)[0]),
        burnCount: Number((statsRaw as any)[1]),
        totalTokenBurned: (statsRaw as any)[2] as bigint,
        totalTokenClaimedToStaking: (statsRaw as any)[3] as bigint,
        totalWethClaimedToStaking: (statsRaw as any)[4] as bigint,
        totalWethClaimedToPlatform: (statsRaw as any)[5] as bigint,
      }
    : null;

  const { writeContract: claim, data: claimHash, isPending: isClaiming, reset: resetClaim } = useWriteContract();
  const { isLoading: isClaimConfirming, isSuccess: claimSucceeded } = useWaitForTransactionReceipt({
    hash: claimHash,
    query: { enabled: !!claimHash },
  });

  useEffect(() => {
    if (claimSucceeded) {
      refetchPending();
      refetchStats();
      resetClaim();
    }
  }, [claimSucceeded, refetchPending, refetchStats, resetClaim]);

  const handleClaim = () => {
    if (positionIdBigInt === undefined) return;
    claim({
      address: feeLockerAddress,
      abi: feeLockerAbi,
      functionName: "collectAndDistribute",
      args: [positionIdBigInt],
      chainId: chain.chainId,
    });
  };

  // Real, on-chain-derived split — not the protocol's configured bps, but
  // how history has actually broken down so far (burn vs. staking vs.
  // platform), so the bar never shows a number the contract hasn't paid out.
  const tokenBurned = stats ? Number(stats.totalTokenBurned) : 0;
  const tokenStaking = stats ? Number(stats.totalTokenClaimedToStaking) : 0;
  const tokenTotal = tokenBurned + tokenStaking;
  const burnPct = tokenTotal > 0 ? (tokenBurned / tokenTotal) * 100 : 0;

  const wethStaking = stats ? Number(stats.totalWethClaimedToStaking) : 0;
  const wethPlatform = stats ? Number(stats.totalWethClaimedToPlatform) : 0;
  const wethTotal = wethStaking + wethPlatform;
  const wethStakingPct = wethTotal > 0 ? (wethStaking / wethTotal) * 100 : 0;

  return (
    <Panel className="mt-4">
      <h3 className="text-sm font-bold text-gold mb-3 inline-flex items-center gap-1.5">
        <Gift size={15} /> Fee Distribution
      </h3>

      {stats && tokenTotal > 0 && (
        <div className="mb-4">
          <div className="flex justify-between text-[11px] text-muted mb-1">
            <span>{symbol} · burned vs. staking</span>
          </div>
          <div className="flex h-3 rounded-full overflow-hidden border border-line">
            <div className="bg-burn" style={{ width: `${burnPct}%` }} />
            <div className="bg-grad-gold" style={{ width: `${100 - burnPct}%` }} />
          </div>
        </div>
      )}
      {stats && wethTotal > 0 && (
        <div className="mb-4">
          <div className="flex justify-between text-[11px] text-muted mb-1">
            <span>WETH · staking vs. platform</span>
          </div>
          <div className="flex h-3 rounded-full overflow-hidden border border-line">
            <div className="bg-grad-gold" style={{ width: `${wethStakingPct}%` }} />
            <div className="bg-grad-green" style={{ width: `${100 - wethStakingPct}%` }} />
          </div>
        </div>
      )}
      <p className="text-xs text-muted mb-3">
        Anyone can trigger a distribution of accumulated LP fees on this position. {symbol} splits between burn and
        the staking pool; WETH splits between the staking pool and the platform. Nothing is claimable to an
        individual wallet.
      </p>

      <div className="flex justify-between text-sm mb-1">
        <span className="text-muted">Uncollected {symbol}</span>
        <span className="font-mono">{formatTokenAmount(pendingToken ?? undefined, decimals)}</span>
      </div>
      <div className="flex justify-between text-sm mb-4">
        <span className="text-muted">Uncollected WETH</span>
        <span className="font-mono">{formatTokenAmount(pendingWeth ?? undefined, 18)}</span>
      </div>

      <div onClick={handleClaim}>
        <Button variant="gold" disabled={isClaiming || isClaimConfirming || positionIdBigInt === undefined}>
          {isClaiming || isClaimConfirming ? "Distributing…" : "Distribute Fees"}
        </Button>
      </div>
      {claimSucceeded && (
        <p className="text-center text-green-lite text-xs mt-2 inline-flex items-center gap-1 justify-center w-full">
          <Check size={13} /> Distributed — {symbol} sent to burn/staking, WETH sent to staking/platform
        </p>
      )}

      {stats && (
        <div className="border-t border-line mt-5 pt-4 grid grid-cols-2 gap-3 text-xs">
          <Stat label="Total burned" value={`${formatTokenAmount(stats.totalTokenBurned, decimals)} ${symbol}`} />
          <Stat label="Burn events" value={formatNumber(stats.burnCount)} />
          <Stat label="Total distributions" value={formatNumber(stats.claimCount)} />
          <Stat label={`To staking (${symbol})`} value={formatTokenAmount(stats.totalTokenClaimedToStaking, decimals)} />
          <Stat label="To staking (WETH)" value={formatTokenAmount(stats.totalWethClaimedToStaking, 18)} />
          <Stat label="To platform (WETH)" value={formatTokenAmount(stats.totalWethClaimedToPlatform, 18)} />
        </div>
      )}
    </Panel>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="font-mono text-text">{value}</div>
    </div>
  );
}
