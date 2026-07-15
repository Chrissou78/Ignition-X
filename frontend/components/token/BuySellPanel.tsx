"use client";

import { useState } from "react";
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseEther, formatEther } from "viem";
import { erc20Abi, swapRouter02Abi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";

const POOL_FEE = 10000;
const DEFAULT_PERCENTAGES = [10, 25, 50, 100];

export function BuySellPanel({
  chain,
  tokenAddress,
  price,
  wethUsdPrice,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
  price: number | null; // project token price in ETH terms
  wethUsdPrice: number | undefined;
}) {
  const { address, isConnected } = useAccount();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [percentages, setPercentages] = useState(DEFAULT_PERCENTAGES);
  const [editingPct, setEditingPct] = useState(false);

  const routerAddress = chain.swapRouterAddress;
  const tokenIn = side === "buy" ? chain.wethAddress : tokenAddress;
  const tokenOut = side === "buy" ? tokenAddress : chain.wethAddress;

  const { data: allowance } = useReadContract({
    address: tokenIn,
    abi: erc20Abi,
    functionName: "allowance",
    args: address ? [address, routerAddress] : undefined,
    query: { enabled: !!address },
  });

  const { data: balance } = useReadContract({
    address: tokenIn,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address },
  });

  const balanceTokens = balance ? Number(formatEther(balance)) : 0;
  const balanceUsd = side === "buy"
    ? (wethUsdPrice ? balanceTokens * wethUsdPrice : null)
    : (price && wethUsdPrice ? balanceTokens * price * wethUsdPrice : null);

  const handlePercentClick = (pct: number) => {
    setAmount((balanceTokens * (pct / 100)).toFixed(6));
  };

  const handlePctEdit = (index: number, value: string) => {
    const n = Math.min(Math.max(Number(value) || 0, 1), 100);
    const next = [...percentages];
    next[index] = n;
    setPercentages(next);
  };

  const { writeContract: approve, data: approveHash, isPending: isApproving } = useWriteContract();
  const { isLoading: isApproveConfirming } = useWaitForTransactionReceipt({ hash: approveHash });

  const { writeContract: swap, data: swapHash, isPending: isSwapping } = useWriteContract();
  const { isLoading: isSwapConfirming, isSuccess: swapSucceeded } = useWaitForTransactionReceipt({ hash: swapHash });

  const amountWei = amount ? parseEther(amount) : 0n;
  const needsApproval = allowance !== undefined && amountWei > 0n && (allowance as bigint) < amountWei;

  const handleApprove = () => {
    approve({ address: tokenIn, abi: erc20Abi, functionName: "approve", args: [routerAddress, amountWei] });
  };

  const handleSwap = () => {
    if (!address || amountWei === 0n) return;
    swap({
      address: routerAddress,
      abi: swapRouter02Abi,
      functionName: "exactInputSingle",
      args: [{
        tokenIn,
        tokenOut,
        fee: POOL_FEE,
        recipient: address,
        amountIn: amountWei,
        amountOutMinimum: 0n,
        sqrtPriceLimitX96: 0n,
      }],
    });
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-5">
      <div className="flex gap-2 mb-4">
        <button
          onClick={() => setSide("buy")}
          className={`flex-1 py-2 rounded-full text-sm font-bold ${side === "buy" ? "bg-grad-gold text-[#241708]" : "bg-bg/70 text-muted border border-line"}`}
        >
          Buy
        </button>
        <button
          onClick={() => setSide("sell")}
          className={`flex-1 py-2 rounded-full text-sm font-bold ${side === "sell" ? "bg-grad-gold text-[#241708]" : "bg-bg/70 text-muted border border-line"}`}
        >
          Sell
        </button>
      </div>

      <div className="flex justify-between text-xs text-muted mb-1">
        <span>Balance: {balanceTokens.toFixed(4)} {side === "buy" ? "ETH" : "tokens"}</span>
        <span>{balanceUsd !== null ? `≈ $${balanceUsd.toFixed(2)}` : ""}</span>
      </div>

      <input
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        placeholder="0.0"
        className="w-full bg-bg/70 border border-line rounded-full px-4 py-3 mb-2 outline-none focus:border-gold font-mono"
      />

      <div className="flex gap-2 mb-4 items-center">
        {percentages.map((pct, i) =>
          editingPct ? (
            <input
              key={i}
              value={pct}
              onChange={(e) => handlePctEdit(i, e.target.value)}
              className="w-12 text-center bg-bg/70 border border-line rounded-full text-xs py-1 font-mono"
            />
          ) : (
            <button
              key={i}
              onClick={() => handlePercentClick(pct)}
              className="flex-1 text-xs font-bold py-1.5 rounded-full border border-line text-muted hover:text-gold hover:border-gold transition-colors"
            >
              {pct}%
            </button>
          )
        )}
        <button onClick={() => setEditingPct(!editingPct)} className="text-xs text-muted hover:text-gold px-1">
          {editingPct ? "✓" : "✎"}
        </button>
      </div>

      {isConnected && needsApproval && (
        <div onClick={handleApprove}>
          <Button variant="gold">{isApproving || isApproveConfirming ? "Approving…" : "Approve"}</Button>
        </div>
      )}

      {isConnected && !needsApproval && (
        <div onClick={handleSwap}>
          <Button variant="gold">{isSwapping || isSwapConfirming ? "Swapping…" : side === "buy" ? "Buy" : "Sell"}</Button>
        </div>
      )}

      {swapSucceeded && <p className="text-center text-green-lite text-sm mt-3">Swap confirmed ✓</p>}
    </div>
  );
}
