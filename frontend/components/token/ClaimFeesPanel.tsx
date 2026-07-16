"use client";
import { formatEther } from "viem";
import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { feeLockerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { usePendingFees } from "@/hooks/usePendingFees";
import { Button } from "@/components/ui/Button";

export function ClaimFeesPanel({
  chain,
  positionId,
  symbol,
  projectTokenIsToken0,
  isCreator,
}: {
  chain: ChainUiConfig;
  positionId: string;
  symbol: string;
  projectTokenIsToken0: boolean | null;
  isCreator: boolean;
}) {
  const { pendingTokenFees, pendingWethFees, feeLockerAddress } = usePendingFees(chain, positionId, projectTokenIsToken0);
  const { writeContract, data: hash, isPending } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  if (!isCreator) return null;

  const hasClaimable = (pendingTokenFees ?? 0n) > 0n || (pendingWethFees ?? 0n) > 0n;

  const handleClaim = () => {
    if (!feeLockerAddress) return;
    writeContract({
      address: feeLockerAddress,
      abi: feeLockerAbi,
      functionName: "collectAndDistribute",
      args: [BigInt(positionId)],
    });
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4">
      <h3 className="text-sm font-bold text-muted mb-3">Creator fees</h3>
      <div className="space-y-1 text-sm mb-4">
        <div className="flex justify-between">
          <span className="text-muted">Your share (${symbol})</span>
          <span className="font-mono text-gold-lite">{pendingTokenFees !== null ? Number(formatEther(pendingTokenFees)).toFixed(4) : "…"}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">Platform share (ETH)</span>
          <span className="font-mono text-muted">{pendingWethFees !== null ? Number(formatEther(pendingWethFees)).toFixed(6) : "…"}</span>
        </div>
      </div>
      <Button onClick={handleClaim} disabled={!hasClaimable || isPending || isConfirming} variant="gold">
        {isPending || isConfirming ? "Claiming…" : hasClaimable ? "Claim fees" : "Nothing to claim yet"}
      </Button>
      {isSuccess && <p className="text-center text-green-lite text-xs mt-2">Claimed ✓ — tokens sent to you, ETH sent to the platform.</p>}
    </div>
  );
}
