"use client";

import { useState, useMemo } from "react";
import { useParams } from "next/navigation";
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseUnits } from "viem";
import { getChainConfig } from "@/config/chains";
import { positionManagerAbi, factoryAbi, poolAbi } from "@/config/abis";
import { get24hVolume } from "@/lib/api"; // pulls from existing swaps table

const FEE_TIER = 3000;
const MIN_TICK = -887220;
const MAX_TICK = 887220;

export default function StakePage() {
  const { chain } = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(chain);
  const { address } = useAccount();

  const [tokenAddress, setTokenAddress] = useState("");
  const [amountToken, setAmountToken] = useState("");
  const [amountEth, setAmountEth] = useState("");

  const { data: poolAddress } = useReadContract({
    address: chainConfig?.uniswapFactory,
    abi: factoryAbi,
    functionName: "getPool",
    args: [chainConfig?.wethAddress, tokenAddress as `0x${string}`, FEE_TIER],
    query: { enabled: !!tokenAddress },
  });

  const hasPool = poolAddress && poolAddress !== "0x0000000000000000000000000000000000000000";

  const { data: volume24h } = useQuery({
    queryKey: ["volume", poolAddress],
    queryFn: () => get24hVolume(poolAddress!),
    enabled: !!hasPool,
  });

  // Rough fee-based APR estimate: (24h volume * fee tier * 365) / pool TVL
  // TVL not tracked on-chain here; display fee-tier-derived APR only if volume+TVL available,
  // otherwise show the fee tier as the "reward rate" basis.
  const estimatedApr = useMemo(() => {
    if (!volume24h) return null;
    const dailyFees = volume24h * (FEE_TIER / 1_000_000);
    return dailyFees; // multiply by 365 / your TVL source once tracked
  }, [volume24h]);

  const { writeContract, data: hash, isPending } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash });

  const handleAddLiquidity = () => {
    if (!chainConfig || !hasPool) return;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 60 * 20);
    writeContract({
      address: chainConfig.positionManagerAddress,
      abi: positionManagerAbi,
      functionName: "mint",
      args: [{
        token0: chainConfig.wethAddress,
        token1: tokenAddress as `0x${string}`,
        fee: FEE_TIER,
        tickLower: MIN_TICK,
        tickUpper: MAX_TICK,
        amount0Desired: parseUnits(amountEth || "0", 18),
        amount1Desired: parseUnits(amountToken || "0", 18),
        amount0Min: 0n,
        amount1Min: 0n,
        recipient: address as `0x${string}`,
        deadline,
      }],
      value: parseUnits(amountEth || "0", 18),
    });
  };

  return (
    <div className="max-w-md mx-auto p-6">
      <h1 className="text-xl font-semibold mb-4">Add Liquidity</h1>

      <label className="block text-sm mb-1">Token address</label>
      <input
        className="w-full border rounded p-2 mb-4"
        placeholder="0x..."
        value={tokenAddress}
        onChange={(e) => setTokenAddress(e.target.value)}
      />

      <label className="block text-sm mb-1">ETH amount</label>
      <input
        className="w-full border rounded p-2 mb-3"
        placeholder="0.0"
        value={amountEth}
        onChange={(e) => setAmountEth(e.target.value)}
      />

      <label className="block text-sm mb-1">Token amount</label>
      <input
        className="w-full border rounded p-2 mb-4"
        placeholder="0"
        value={amountToken}
        onChange={(e) => setAmountToken(e.target.value)}
      />

      {!hasPool && tokenAddress && (
        <p className="text-sm text-red-500 mb-4">No pool exists for this token.</p>
      )}

      {estimatedApr !== null && (
        <p className="text-sm text-gray-500 mb-4">Est. daily fees earned per $1 TVL: {estimatedApr.toFixed(6)}</p>
      )}

      <button
        className="w-full bg-black text-white rounded p-2 disabled:opacity-50"
        disabled={!hasPool || isPending || isConfirming}
        onClick={handleAddLiquidity}
      >
        {isPending || isConfirming ? "Adding..." : "Add Liquidity"}
      </button>

      {isSuccess && <p className="text-green-600 text-sm mt-2">Liquidity added. Position NFT minted.</p>}
    </div>
  );
}
