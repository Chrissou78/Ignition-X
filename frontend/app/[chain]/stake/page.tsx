"use client";

import { useState, useMemo, useEffect } from "react";
import { useParams } from "next/navigation";
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseUnits, formatUnits, zeroAddress } from "viem";
import { getChainConfig } from "@/config/chains";
import { erc20Abi, v4PoolManagerAbi, v4PositionManagerAbi, v4StateViewAbi, permit2Abi } from "@/config/abis";
import {
  getPoolId, sortCurrencies, fullRangeTicks, priceToTick, tickToPrice,
  encodeMintPosition, FEE_TIERS, priceToSqrtPriceX96, type PoolKey,
} from "@/lib/uniswapV4";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

const HOOKS_NONE = zeroAddress; // no hook, plain V4 pool

export default function StakePage() {
  const { chain } = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(chain);
  const { address } = useAccount();

  const [tokenAddress, setTokenAddress] = useState("");
  const [feeIndex, setFeeIndex] = useState(2); // default 0.3%
  const [rangeMode, setRangeMode] = useState<"full" | "custom">("full");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [startPrice, setStartPrice] = useState("1");
  const [amountToken, setAmountToken] = useState("");
  const [amountEth, setAmountEth] = useState("");

  const feeTier = FEE_TIERS[feeIndex];

  const poolKey: PoolKey | null = useMemo(() => {
    if (!chainConfig || !tokenAddress) return null;
    const [currency0, currency1] = sortCurrencies(chainConfig.wethAddress, tokenAddress as `0x${string}`);
    return { currency0, currency1, fee: feeTier.fee, tickSpacing: feeTier.tickSpacing, hooks: HOOKS_NONE };
  }, [chainConfig, tokenAddress, feeTier]);

  const poolId = poolKey ? getPoolId(poolKey) : undefined;
  const wethIsToken0 = poolKey ? poolKey.currency0.toLowerCase() === chainConfig?.wethAddress.toLowerCase() : true;

  const { data: slot0, refetch: refetchSlot0 } = useReadContract({
    address: chainConfig?.v4StateView,
    abi: v4StateViewAbi,
    functionName: "getSlot0",
    args: poolId ? [poolId] : undefined,
    query: { enabled: !!poolId },
  });

  const poolExists = !!slot0 && slot0[0] > 0n;

  const { data: tokenSymbol } = useReadContract({
    address: tokenAddress as `0x${string}`, abi: erc20Abi, functionName: "symbol",
    query: { enabled: !!tokenAddress },
  });

  // Permit2 allowance for the project token (WETH swap side goes in as native value)
  const { data: permit2Allowance, refetch: refetchPermit2 } = useReadContract({
    address: chainConfig?.permit2,
    abi: permit2Abi,
    functionName: "allowance",
    args: address && chainConfig ? [address, tokenAddress as `0x${string}`, chainConfig.v4PositionManager] : undefined,
    query: { enabled: !!address && !!tokenAddress && !!chainConfig },
  });

  const parsedTokenAmount = useMemo(() => {
    try { return amountToken ? parseUnits(amountToken, 18) : 0n; } catch { return 0n; }
  }, [amountToken]);
  const parsedEthAmount = useMemo(() => {
    try { return amountEth ? parseUnits(amountEth, 18) : 0n; } catch { return 0n; }
  }, [amountEth]);

  const needsPermit2Approval =
    permit2Allowance !== undefined && (permit2Allowance[0] as bigint) < parsedTokenAmount;

  // --- Approve via Permit2 ---
  const { writeContract: approvePermit2, data: approveHash, isPending: isApproving } = useWriteContract();
  useWaitForTransactionReceipt({ hash: approveHash, query: { enabled: !!approveHash } });

  const handleApprove = () => {
    if (!chainConfig || !tokenAddress) return;
    approvePermit2(
      {
        address: chainConfig.permit2,
        abi: permit2Abi,
        functionName: "approve",
        args: [tokenAddress as `0x${string}`, chainConfig.v4PositionManager, parsedTokenAmount, 0],
      },
      { onSuccess: () => refetchPermit2() }
    );
  };

  // Also need plain ERC20 approve to Permit2 itself (standard Permit2 pattern: approve Permit2 once, unlimited)
  const { data: erc20Allowance, refetch: refetchErc20 } = useReadContract({
    address: tokenAddress as `0x${string}`, abi: erc20Abi, functionName: "allowance",
    args: address && chainConfig ? [address, chainConfig.permit2] : undefined,
    query: { enabled: !!address && !!tokenAddress && !!chainConfig },
  });
  const needsErc20Approval = erc20Allowance !== undefined && erc20Allowance < parsedTokenAmount;

  const { writeContract: approveErc20, data: erc20ApproveHash, isPending: isApprovingErc20 } = useWriteContract();
  useWaitForTransactionReceipt({ hash: erc20ApproveHash, query: { enabled: !!erc20ApproveHash } });

  const handleApproveErc20 = () => {
    if (!chainConfig || !tokenAddress) return;
    approveErc20(
      {
        address: tokenAddress as `0x${string}`, abi: erc20Abi, functionName: "approve",
        args: [chainConfig.permit2, 2n ** 256n - 1n],
      },
      { onSuccess: () => refetchErc20() }
    );
  };

  // --- Initialize pool (if it doesn't exist) ---
  const { writeContract: initPool, data: initHash, isPending: isInitializing } = useWriteContract();
  const { isSuccess: initSuccess } = useWaitForTransactionReceipt({ hash: initHash, query: { enabled: !!initHash } });

  useEffect(() => { if (initSuccess) refetchSlot0(); }, [initSuccess]);

  const handleInitPool = () => {
    if (!chainConfig || !poolKey) return;
    const price = parseFloat(startPrice);
    const sqrtPriceX96 = priceToSqrtPriceX96(wethIsToken0 ? 1 / price : price);
    initPool({
      address: chainConfig.v4PoolManager,
      abi: v4PoolManagerAbi,
      functionName: "initialize",
      args: [poolKey, sqrtPriceX96],
    });
  };

  // --- Mint position (add liquidity) ---
  const { writeContract: mint, data: mintHash, isPending: isMinting } = useWriteContract();
  const { isLoading: isConfirmingMint, isSuccess: mintSuccess } = useWaitForTransactionReceipt({ hash: mintHash });

  const handleAddLiquidity = () => {
    if (!chainConfig || !poolKey || !address || !slot0) return;

    let tickLower: number, tickUpper: number;
    if (rangeMode === "full") {
      ({ tickLower, tickUpper } = fullRangeTicks(feeTier.tickSpacing));
    } else {
      const pMin = parseFloat(minPrice);
      const pMax = parseFloat(maxPrice);
      const t1 = priceToTick(wethIsToken0 ? 1 / pMax : pMin, feeTier.tickSpacing);
      const t2 = priceToTick(wethIsToken0 ? 1 / pMin : pMax, feeTier.tickSpacing);
      tickLower = Math.min(t1, t2);
      tickUpper = Math.max(t1, t2);
    }

    const amount0Max = wethIsToken0 ? parsedEthAmount : parsedTokenAmount;
    const amount1Max = wethIsToken0 ? parsedTokenAmount : parsedEthAmount;

    // Liquidity param is required by MINT_POSITION; pass a conservative estimate,
    // the actual amounts pulled are capped by amount0Max/amount1Max regardless.
    const liquidity = amount0Max < amount1Max ? amount0Max : amount1Max;

    const unlockData = encodeMintPosition({
      poolKey,
      tickLower,
      tickUpper,
      liquidity,
      amount0Max,
      amount1Max,
      recipient: address,
    });

    const deadline = BigInt(Math.floor(Date.now() / 1000) + 60 * 20);

    mint({
      address: chainConfig.v4PositionManager,
      abi: v4PositionManagerAbi,
      functionName: "modifyLiquidities",
      args: [unlockData, deadline],
      value: parsedEthAmount,
    });
  };

  if (!chainConfig) return null;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-4">
        <Panel>
          <h1 className="font-display text-2xl text-gold-lite mb-4">Provide Liquidity (V4)</h1>

          <label className="text-sm text-muted block mb-1">Token address</label>
          <input
            className="w-full bg-bg-2 border border-line rounded-xl p-3 mb-4 text-ink focus:border-gold outline-none"
            placeholder="0x..."
            value={tokenAddress}
            onChange={(e) => setTokenAddress(e.target.value)}
          />

          <label className="text-sm text-muted block mb-1">Fee tier</label>
          <div className="flex gap-2 mb-4">
            {FEE_TIERS.map((f, i) => (
              <button
                key={f.fee}
                onClick={() => setFeeIndex(i)}
                className={`px-3 py-1.5 rounded-full border text-xs ${
                  i === feeIndex ? "border-gold text-gold-lite" : "border-line text-muted"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {tokenAddress && !poolExists && (
            <div className="border border-line rounded-xl p-4 mb-4 space-y-3">
              <p className="text-sm text-gold-lite">No pool exists for this token + fee tier. Initialize it:</p>
              <label className="text-sm text-muted block mb-1">
                Starting price ({tokenSymbol ?? "token"} per {chainConfig.nativeCurrencyLabel})
              </label>
              <input
                className="w-full bg-bg-2 border border-line rounded-xl p-3 text-ink focus:border-gold outline-none"
                value={startPrice}
                onChange={(e) => setStartPrice(e.target.value)}
              />
              <Button onClick={handleInitPool} disabled={isInitializing} size="sm">
                {isInitializing ? "Initializing..." : "Initialize pool"}
              </Button>
            </div>
          )}

          {poolExists && (
            <>
              <label className="text-sm text-muted block mb-1">Range</label>
              <div className="flex gap-2 mb-4">
                <button
                  onClick={() => setRangeMode("full")}
                  className={`px-3 py-1.5 rounded-full border text-xs ${rangeMode === "full" ? "border-gold text-gold-lite" : "border-line text-muted"}`}
                >
                  Full range
                </button>
                <button
                  onClick={() => setRangeMode("custom")}
                  className={`px-3 py-1.5 rounded-full border text-xs ${rangeMode === "custom" ? "border-gold text-gold-lite" : "border-line text-muted"}`}
                >
                  Custom range
                </button>
              </div>

              {rangeMode === "custom" && (
                <div className="grid grid-cols-2 gap-3 mb-4">
                  <div>
                    <label className="text-sm text-muted block mb-1">Min price</label>
                    <input className="w-full bg-bg-2 border border-line rounded-xl p-3 text-ink focus:border-gold outline-none" value={minPrice} onChange={(e) => setMinPrice(e.target.value)} />
                  </div>
                  <div>
                    <label className="text-sm text-muted block mb-1">Max price</label>
                    <input className="w-full bg-bg-2 border border-line rounded-xl p-3 text-ink focus:border-gold outline-none" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} />
                  </div>
                </div>
              )}

              <label className="text-sm text-muted block mb-1">ETH amount</label>
              <input
                className="w-full bg-bg-2 border border-line rounded-xl p-3 mb-3 text-ink focus:border-gold outline-none"
                value={amountEth}
                onChange={(e) => setAmountEth(e.target.value)}
              />

              <label className="text-sm text-muted block mb-1">Token amount</label>
              <input
                className="w-full bg-bg-2 border border-line rounded-xl p-3 mb-4 text-ink focus:border-gold outline-none"
                value={amountToken}
                onChange={(e) => setAmountToken(e.target.value)}
              />

              {needsErc20Approval ? (
                <Button onClick={handleApproveErc20} disabled={isApprovingErc20}>
                  {isApprovingErc20 ? "Approving..." : "Approve token (1/2)"}
                </Button>
              ) : needsPermit2Approval ? (
                <Button onClick={handleApprove} disabled={isApproving}>
                  {isApproving ? "Approving..." : "Approve via Permit2 (2/2)"}
                </Button>
              ) : (
                <Button onClick={handleAddLiquidity} disabled={isMinting || isConfirmingMint}>
                  {isMinting || isConfirmingMint ? "Adding..." : "Add Liquidity"}
                </Button>
              )}

              {mintSuccess && <p className="text-green-lite text-sm mt-3">Liquidity added. Position NFT minted.</p>}
            </>
          )}
        </Panel>

        <p className="text-xs text-muted">
          APR display pending: needs pool volume/TVL tracked by the indexer (not yet implemented).
        </p>
      </main>
    </PageChrome>
  );
}
