"use client";

import { useState } from "react";
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseEther, formatEther } from "viem";
import { erc20Abi, swapRouter02Abi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";

const SWAP_ROUTER_02: Record<string, `0x${string}`> = {
  "robinhood-testnet": "0x11B486c5cA62331F06C21cc84AB15Fd2676035d0",
};

const POOL_FEE = 10000; // matches LaunchFactory.POOL_FEE — 1%

export function BuySellPanel({
  chain,
  tokenAddress,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
}) {
  const { address, isConnected } = useAccount();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");

  const routerAddress = SWAP_ROUTER_02[chain.slug];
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

  const { writeContract: approve, data: approveHash, isPending: isApproving } = useWriteContract();
  const { writeContract: swap, data: swapHash, isPending: isSwapping } = useWriteContract();

  const { isLoading: isApproveConfirming } = useWaitForTransactionReceipt({ hash: approveHash });
  const { isLoading: isSwapConfirming, isSuccess: swapSucceeded } = useWaitForTransactionReceipt({ hash: swapHash });

  const amountInWei = amount ? parseEther(amount) : 0n;
  const needsApproval = allowance !== undefined && amountInWei > 0n && (allowance as bigint) < amountInWei;

  const handleApprove = () => {
    approve({
      address: tokenIn,
      abi: erc20Abi,
      functionName: "approve",
      args: [routerAddress, amountInWei],
    });
  };

  const handleSwap = () => {
    if (!address) return;
    swap({
      address: routerAddress,
      abi: swapRouter02Abi,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn,
          tokenOut,
          fee: POOL_FEE,
          recipient: address,
          amountIn: amountInWei,
          amountOutMinimum: 0n, // testnet only — see caveat below on slippage protection
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-5">
      <div className="flex gap-2 mb-4">
        <button
          onClick={() => setSide("buy")}
          className={`flex-1 py-2 rounded-full font-bold text-sm transition-colors ${
            side === "buy" ? "bg-grad-gold text-[#241708]" : "bg-bg/50 text-muted border border-line"
          }`}
        >
          Buy
        </button>
        <button
          onClick={() => setSide("sell")}
          className={`flex-1 py-2 rounded-full font-bold text-sm transition-colors ${
            side === "sell" ? "bg-grad-gold text-[#241708]" : "bg-bg/50 text-muted border border-line"
          }`}
        >
          Sell
        </button>
      </div>

      <div className="flex items-center gap-2 bg-bg/60 border border-line rounded-2xl px-4 py-3 mb-2">
        <input
          type="number"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.0"
          className="flex-1 bg-transparent outline-none font-mono text-xl text-cream min-w-0"
        />
        <span className="font-bold text-gold-lite text-sm">{side === "buy" ? "WETH" : "TOKEN"}</span>
      </div>

      {balance !== undefined && (
        <p className="text-xs text-muted mb-4">
          Balance: {formatEther(balance as bigint).slice(0, 10)}
        </p>
      )}

      {!isConnected && (
        <p className="text-center text-muted text-sm py-2">Connect your wallet to trade.</p>
      )}

      {isConnected && needsApproval && (
        <Button onClick={handleApprove} variant="gold">
          {isApproving || isApproveConfirming ? "Approving…" : "Approve"}
        </Button>
      )}

      {isConnected && !needsApproval && (
        <div onClick={handleSwap}>
          <Button variant="gold">
            {isSwapping || isSwapConfirming ? "Swapping…" : side === "buy" ? "Buy" : "Sell"}
          </Button>
        </div>
      )}

      {swapSucceeded && <p className="text-center text-green-lite text-sm mt-3">Swap confirmed ✓</p>}
    </div>
  );
}
