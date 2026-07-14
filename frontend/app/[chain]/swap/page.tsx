"use client";

import { useState, useMemo, useEffect } from "react";
import { useParams } from "next/navigation";
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseUnits, formatUnits } from "viem";
import { getChainConfig } from "@/config/chains";
import { quoterAbi, swapRouterAbi, factoryAbi, erc20Abi } from "@/config/abis";

const FEE_TIER = 3000; // 0.3%, matches LaunchFactory single-sided seed tier

export default function SwapPage() {
  const { chain } = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(chain);
  const { address } = useAccount();

  const [tokenOut, setTokenOut] = useState("");
  const [amountIn, setAmountIn] = useState("");
  const [pool, setPool] = useState<`0x${string}` | undefined>();

  const { data: poolAddress } = useReadContract({
    address: chainConfig?.uniswapFactory,
    abi: factoryAbi,
    functionName: "getPool",
    args: [chainConfig?.wethAddress, tokenOut as `0x${string}`, FEE_TIER],
    query: { enabled: !!tokenOut },
  });

  useEffect(() => {
    if (poolAddress && poolAddress !== "0x0000000000000000000000000000000000000000") {
      setPool(poolAddress as `0x${string}`);
    } else {
      setPool(undefined);
    }
  }, [poolAddress]);

  const parsedAmountIn = useMemo(() => {
    try {
      return amountIn ? parseUnits(amountIn, 18) : 0n;
    } catch {
      return 0n;
    }
  }, [amountIn]);

  const { data: quote } = useReadContract({
    address: chainConfig?.quoterAddress,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [{
      tokenIn: chainConfig?.wethAddress as `0x${string}`,
      tokenOut: tokenOut as `0x${string}`,
      amountIn: parsedAmountIn,
      fee: FEE_TIER,
      sqrtPriceLimitX96: 0n,
    }],
    query: { enabled: !!pool && parsedAmountIn > 0n },
  });

  const amountOut = quote?.[0];

  const { writeContract, data: hash, isPending } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash });

  const handleSwap = () => {
    if (!chainConfig || !amountOut) return;
    const minOut = (amountOut * 99n) / 100n; // 1% slippage
    writeContract({
      address: chainConfig.swapRouterAddress,
      abi: swapRouterAbi,
      functionName: "exactInputSingle",
      args: [{
        tokenIn: chainConfig.wethAddress,
        tokenOut: tokenOut as `0x${string}`,
        fee: FEE_TIER,
        recipient: address as `0x${string}`,
        amountIn: parsedAmountIn,
        amountOutMinimum: minOut,
        sqrtPriceLimitX96: 0n,
      }],
      value: parsedAmountIn, // ETH -> token swap; router wraps internally if configured, else pre-wrap WETH
    });
  };

  return (
    <div className="max-w-md mx-auto p-6">
      <h1 className="text-xl font-semibold mb-4">Swap</h1>

      <label className="block text-sm mb-1">Token address</label>
      <input
        className="w-full border rounded p-2 mb-4"
        placeholder="0x..."
        value={tokenOut}
        onChange={(e) => setTokenOut(e.target.value)}
      />

      <label className="block text-sm mb-1">Amount (ETH)</label>
      <input
        className="w-full border rounded p-2 mb-4"
        placeholder="0.0"
        value={amountIn}
        onChange={(e) => setAmountIn(e.target.value)}
      />

      {amountOut !== undefined && (
        <p className="text-sm text-gray-500 mb-4">
          Est. output: {formatUnits(amountOut, 18)}
        </p>
      )}

      {!pool && tokenOut && (
        <p className="text-sm text-red-500 mb-4">No pool found for this token/fee tier.</p>
      )}

      <button
        className="w-full bg-black text-white rounded p-2 disabled:opacity-50"
        disabled={!pool || parsedAmountIn === 0n || isPending || isConfirming}
        onClick={handleSwap}
      >
        {isPending || isConfirming ? "Swapping..." : "Swap"}
      </button>

      {isSuccess && <p className="text-green-600 text-sm mt-2">Swap confirmed.</p>}
    </div>
  );
}
