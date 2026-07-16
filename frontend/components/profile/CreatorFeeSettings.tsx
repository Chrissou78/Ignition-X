// frontend/components/profile/CreatorFeeSettings.tsx
"use client";
import { useState } from "react";
import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { feeLockerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { ClaimFeesPanel } from "@/components/token/ClaimFeesPanel";
import { Button } from "@/components/ui/Button";

export function CreatorFeeSettings({ chain, launch }: { chain: ChainUiConfig; launch: any }) {
  const [bps, setBps] = useState(0);
  const { writeContract, data: hash, isPending } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  const handleSave = () => {
    writeContract({ address: chain.feeLockerAddress, abi: feeLockerAbi, functionName: "setCreatorBurnBps", args: [BigInt(launch.position_id), bps * 100] });
  };

  return (
    <div className="mt-3 pt-3 border-t border-line/50 space-y-3">
      <div>
        <label className="text-xs text-muted block mb-1">Auto-burn {bps}% of your token fee share on every claim</label>
        <input type="range" min={0} max={100} value={bps} onChange={(e) => setBps(Number(e.target.value))} className="w-full" />
      </div>
      <Button variant="ghost" onClick={handleSave} disabled={isPending || isConfirming}>{isPending || isConfirming ? "Saving…" : "Save setting"}</Button>
      {isSuccess && <p className="text-green-lite text-xs">Saved — applies from your next claim onward.</p>}
      <ClaimFeesPanel chain={chain} positionId={launch.position_id} symbol={launch.symbol} projectTokenIsToken0={launch.project_token_is_token0} isCreator={true} />
    </div>
  );
}
