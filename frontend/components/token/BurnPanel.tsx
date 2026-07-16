"use client";
import { useState } from "react";
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { formatEther, parseEther } from "viem";
import { erc20Abi } from "@/config/abis";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { Button } from "@/components/ui/Button";

const PCTS = [25, 50, 100];

export function BurnPanel({
  tokenAddress,
  symbol,
  isCreator,
}: {
  tokenAddress: `0x${string}`;
  symbol: string;
  isCreator: boolean;
}) {
  const { address } = useAccount();
  const [amount, setAmount] = useState("");

  const { data: balance, refetch: refetchBalance } = useReadContract({
    address: tokenAddress, abi: erc20Abi, functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && isCreator },
  });

  const { data: totalSupply, refetch: refetchSupply } = useReadContract({
    address: tokenAddress, abi: erc20Abi, functionName: "totalSupply",
    query: { refetchInterval: 20000 },
  });

  const { writeContract, data: hash, isPending } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  if (!isCreator) return null;

  const balanceTokens = balance ? Number(formatEther(balance as bigint)) : 0;
  const currentSupply = totalSupply ? Number(formatEther(totalSupply as bigint)) : PROJECT_SUPPLY;
  const burned = PROJECT_SUPPLY - currentSupply;
  const burnedPct = (burned / PROJECT_SUPPLY) * 100;

  const handlePct = (pct: number) => setAmount((balanceTokens * (pct / 100)).toFixed(6));

  const handleBurn = () => {
    if (!amount || Number(amount) <= 0) return;
    writeContract(
      { address: tokenAddress, abi: erc20Abi, functionName: "burn", args: [parseEther(amount)] },
      { onSuccess: () => { refetchBalance(); refetchSupply(); } }
    );
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4">
      <h3 className="text-sm font-bold text-muted mb-3">Burn ${symbol}</h3>
      <p className="text-xs text-muted mb-3">
        Permanently removes tokens from supply, including any you've claimed as creator fees. This cannot be undone.
      </p>
      <div className="flex justify-between text-xs text-muted mb-1">
        <span>Your balance: {balanceTokens.toFixed(4)}</span>
        <span>Total burned: {burned.toLocaleString(undefined, { maximumFractionDigits: 0 })} ({burnedPct.toFixed(2)}%)</span>
      </div>
      <input
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        placeholder="0.0"
        className="w-full bg-bg/70 border border-line rounded-full px-4 py-2.5 mb-2 outline-none focus:border-gold font-mono text-sm"
      />
      <div className="flex gap-2 mb-3">
        {PCTS.map((p) => (
          <button key={p} onClick={() => handlePct(p)} className="flex-1 text-xs font-bold py-1.5 rounded-full border border-line text-muted hover:text-gold hover:border-gold transition-colors">
            {p}%
          </button>
        ))}
      </div>
      <Button onClick={handleBurn} disabled={!amount || Number(amount) <= 0 || isPending || isConfirming} variant="ghost">
        {isPending || isConfirming ? "Burning…" : "Burn tokens"}
      </Button>
      {isSuccess && <p className="text-center text-green-lite text-xs mt-2">Burned ✓ — supply reduced.</p>}
    </div>
  );
}
