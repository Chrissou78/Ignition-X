"use client";

import { useEffect, useState } from "react";
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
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
  isCreator,
}: {
  chain: ChainUiConfig;
  positionId: bigint | number | undefined;
  symbol: string;
  decimals?: number;
  projectTokenIsToken0: boolean | null;
  isCreator: boolean;
}) {
  const { address } = useAccount();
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
    query: { enabled: positionIdBigInt !== undefined },
  });

  const stats = statsRaw
    ? {
        creatorBurnBps: Number((statsRaw as any)[0]),
        totalBurned: (statsRaw as any)[1] as bigint,
        burnCount: Number((statsRaw as any)[2]),
        totalClaimedToCreator: (statsRaw as any)[3] as bigint,
        totalClaimedToPlatform: (statsRaw as any)[4] as bigint,
        claimCount: Number((statsRaw as any)[5]),
      }
    : null;

  const [burnPct, setBurnPct] = useState<number>(0);
  useEffect(() => {
    if (stats) setBurnPct(stats.creatorBurnBps / 100);
  }, [stats?.creatorBurnBps]);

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

  const {
    writeContract: setBurnBps,
    data: setBurnHash,
    isPending: isSettingBurn,
    reset: resetSetBurn,
  } = useWriteContract();
  const { isLoading: isSetBurnConfirming, isSuccess: setBurnSucceeded } = useWaitForTransactionReceipt({
    hash: setBurnHash,
    query: { enabled: !!setBurnHash },
  });

  useEffect(() => {
    if (setBurnSucceeded) {
      refetchStats();
      resetSetBurn();
    }
  }, [setBurnSucceeded, refetchStats, resetSetBurn]);

  const handleSaveBurnPct = () => {
    if (positionIdBigInt === undefined) return;
    const bps = Math.round(burnPct * 100);
    setBurnBps({
      address: feeLockerAddress,
      abi: feeLockerAbi,
      functionName: "setCreatorBurnBps",
      args: [positionIdBigInt, bps],
      chainId: chain.chainId,
    });
  };

  const burnPctDirty = stats !== null && Math.round(burnPct * 100) !== stats.creatorBurnBps;

  return (
    <Panel className="mt-4">
      <h3 className="text-sm font-bold text-gold mb-3">Creator Fees</h3>

      {isCreator ? (
        <>
          <div className="flex justify-between text-sm mb-1">
            <span className="text-muted">Pending {symbol}</span>
            <span className="font-mono">{formatTokenAmount(pendingToken ?? undefined, decimals)}</span>
          </div>
          <div className="flex justify-between text-sm mb-4">
            <span className="text-muted">Pending WETH</span>
            <span className="font-mono">{formatTokenAmount(pendingWeth ?? undefined, 18)}</span>
          </div>

          <div onClick={handleClaim}>
            <Button
              variant="gold"
              disabled={isClaiming || isClaimConfirming || positionIdBigInt === undefined}
            >
              {isClaiming || isClaimConfirming ? "Claiming…" : "Claim Fees"}
            </Button>
          </div>
          {claimSucceeded && (
            <p className="text-center text-green-lite text-xs mt-2">
              Claimed — {symbol} sent to you, WETH sent to platform ✓
            </p>
          )}

          <div className="border-t border-line mt-5 pt-4">
            <div className="flex justify-between items-baseline mb-1">
              <span className="text-sm font-bold text-text">Auto-burn on claim</span>
              <span className="text-xs font-mono text-gold">{burnPct}%</span>
            </div>
            <p className="text-xs text-muted mb-3">
              Automatically burn this % of your {symbol} fee share every time you claim.
              This is separate from spontaneous burns holders can do anytime in Buy/Sell/Burn.
            </p>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={burnPct}
              onChange={(e) => setBurnPct(Number(e.target.value))}
              className="w-full mb-3"
            />
            {burnPctDirty && (
              <div onClick={handleSaveBurnPct}>
                <Button variant="ghost" disabled={isSettingBurn || isSetBurnConfirming}>
                  {isSettingBurn || isSetBurnConfirming ? "Saving…" : "Save Burn Allocation"}
                </Button>
              </div>
            )}
          </div>
        </>
      ) : (
        <p className="text-xs text-muted mb-3">Only the creator can claim fees or change burn allocation.</p>
      )}

      {stats && (
        <div className="border-t border-line mt-5 pt-4 grid grid-cols-2 gap-3 text-xs">
          <Stat label="Total burned" value={`${formatTokenAmount(stats.totalBurned, decimals)} ${symbol}`} />
          <Stat label="Burn events" value={formatNumber(stats.burnCount)} />
          <Stat label="Auto-burn rate" value={`${stats.creatorBurnBps / 100}%`} />
          <Stat label="Total claims" value={formatNumber(stats.claimCount)} />
          <Stat label={`Claimed to creator (${symbol})`} value={formatTokenAmount(stats.totalClaimedToCreator, decimals)} />
          <Stat label="Claimed to platform (WETH)" value={formatTokenAmount(stats.totalClaimedToPlatform, 18)} />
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
