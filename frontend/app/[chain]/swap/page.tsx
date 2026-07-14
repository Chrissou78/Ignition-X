"use client";

import { useState, useMemo } from "react";
import { useParams } from "next/navigation";
import { useAccount, useReadContract, useReadContracts, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseUnits, formatUnits } from "viem";
import { getChainConfig } from "@/config/chains";
import { quoterAbi, factoryAbi, poolAbi, platformFeeRouterAbi } from "@/config/abis";
import { useTokenList, TokenListEntry } from "@/hooks/useTokenList";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { PriceChart } from "@/components/swap/PriceChart";
import { AdBanner } from "@/components/AdBanner";
import { TokenSelector } from "@/components/swap/TokenSelector";
import { SlippageSettings, useSlippage } from "@/components/swap/SlippageSettings";

const FEE_TIERS = [500, 3000, 10000] as const;

export default function SwapPage() {
  const { chain } = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(chain);
  const { address } = useAccount();
  const { slippage, setSlippage } = useSlippage();
  const { tokens: tokenList } = useTokenList(chainConfig);

  const nativeEntry = tokenList.find((t) => t.address.toLowerCase() === chainConfig?.wethAddress.toLowerCase()) ?? null;
  const [tokenIn, setTokenIn] = useState<TokenListEntry | null>(null);
  const [tokenOut, setTokenOut] = useState<TokenListEntry | null>(null);
  const [amountIn, setAmountIn] = useState("");

  useMemo(() => {
    if (!tokenIn && nativeEntry) setTokenIn(nativeEntry);
    if (!tokenOut && tokenList.length > 1) setTokenOut(tokenList.find((t) => t.address !== nativeEntry?.address) ?? null);
  }, [tokenList, nativeEntry]);

  const isEthIn = tokenIn?.address.toLowerCase() === chainConfig?.wethAddress.toLowerCase();

  const { data: poolResults } = useReadContracts({
    contracts: tokenIn && tokenOut && chainConfig
      ? FEE_TIERS.map((fee) => ({
          address: chainConfig.uniswapFactoryAddress,
          abi: factoryAbi,
          functionName: "getPool" as const,
          args: [tokenIn.address, tokenOut.address, fee] as const,
        }))
      : [],
    query: { enabled: !!tokenIn && !!tokenOut && !!chainConfig },
  });

  const foundTier = useMemo(() => {
    if (!poolResults) return null;
    for (let i = 0; i < FEE_TIERS.length; i++) {
      const r = poolResults[i];
      if (r?.status === "success" && r.result !== "0x0000000000000000000000000000000000000000") {
        return { pool: r.result as `0x${string}`, fee: FEE_TIERS[i] };
      }
    }
    return null;
  }, [poolResults]);

  const poolAddress = foundTier?.pool;
  const hasPool = !!foundTier;
  const activeFee = foundTier?.fee ?? 3000;

  const { data: slot0 } = useReadContract({
    address: poolAddress as `0x${string}`, abi: poolAbi, functionName: "slot0",
    query: { enabled: hasPool, refetchInterval: 6000 },
  });

  const parsedAmountIn = useMemo(() => {
    try { return amountIn && tokenIn ? parseUnits(amountIn, tokenIn.decimals) : 0n; } catch { return 0n; }
  }, [amountIn, tokenIn]);

  const { data: quote } = useReadContract({
    address: chainConfig?.quoterV2Address,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: tokenIn && tokenOut ? [{
      tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn: parsedAmountIn,
      fee: activeFee, sqrtPriceLimitX96: 0n,
    }] : undefined,
    query: { enabled: hasPool && parsedAmountIn > 0n },
  });

  const { data: feeBps } = useReadContract({
    address: chainConfig?.platformFeeRouterAddress, abi: platformFeeRouterAbi, functionName: "swapFeeBps",
    query: { enabled: !!chainConfig?.platformFeeRouterAddress },
  });

  const grossOut = quote?.[0] ?? 0n;
  const platformFeeAmount = feeBps ? (grossOut * feeBps) / 10000n : 0n;
  const netOut = grossOut - platformFeeAmount;
  const minOut = netOut ? (netOut * BigInt(Math.floor((100 - slippage) * 100))) / 10000n : 0n;

  const rate = grossOut && parsedAmountIn ? Number(formatUnits(grossOut, tokenOut?.decimals ?? 18)) / Number(formatUnits(parsedAmountIn, tokenIn?.decimals ?? 18)) : null;

  const { writeContract, data: hash, isPending } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash });

  const handleSwap = () => {
    if (!chainConfig || !tokenIn || !tokenOut || !chainConfig.platformFeeRouterAddress) return;
    if (isEthIn) {
      writeContract({
        address: chainConfig.platformFeeRouterAddress,
        abi: platformFeeRouterAbi,
        functionName: "swapExactETHForToken",
        args: [tokenOut.address, activeFee, minOut, 0n, chainConfig.wethAddress],
        value: parsedAmountIn,
      });
    } else {
      writeContract({
        address: chainConfig.platformFeeRouterAddress,
        abi: platformFeeRouterAbi,
        functionName: "swapExactTokenForETH",
        args: [tokenIn.address, activeFee, parsedAmountIn, minOut, 0n, chainConfig.wethAddress],
      });
    }
  };

  if (!chainConfig) return null;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-3xl mx-auto px-4 pt-28 pb-16 space-y-4">
        <AdBanner chainId={chainConfig.chainId} />

        <Panel>
          <PriceChart poolAddress={hasPool ? (poolAddress as `0x${string}`) : undefined} />
          {slot0 && (
            <div className="grid grid-cols-2 gap-3 mt-3 text-sm border-t border-line pt-3">
              <div><span className="text-muted">Current tick</span><div className="font-mono text-cream">{slot0[1]}</div></div>
              <div><span className="text-muted">Fee tier</span><div className="font-mono text-cream">{(activeFee / 10000).toFixed(2)}%</div></div>
            </div>
          )}
        </Panel>

        <Panel>
          <h1 className="font-display text-2xl text-gold-lite mb-4">Swap</h1>

          <div className="border border-line rounded-xl p-3 mb-3">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-muted">You pay</span>
              <TokenSelector tokens={tokenList} selected={tokenIn} onSelect={setTokenIn} isNative={!!isEthIn} />
            </div>
            <input
              className="w-full bg-transparent text-2xl outline-none"
              placeholder="0.0"
              value={amountIn}
              onChange={(e) => setAmountIn(e.target.value)}
            />
          </div>

          <div className="border border-line rounded-xl p-3 mb-3">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-muted">You receive</span>
              <TokenSelector tokens={tokenList} selected={tokenOut} onSelect={setTokenOut} isNative={false} />
            </div>
            <div className="text-2xl text-muted">
              {netOut ? formatUnits(netOut, tokenOut?.decimals ?? 18) : "0.0"}
            </div>
          </div>

          <div className="mb-4"><SlippageSettings slippage={slippage} setSlippage={setSlippage} /></div>

          {rate !== null && tokenIn && tokenOut && (
            <p className="text-xs text-muted mb-2">
              1 {tokenIn.symbol} ≈ {rate.toFixed(6)} {tokenOut.symbol}
            </p>
          )}

          {feeBps !== undefined && grossOut > 0n && (
            <div className="text-xs text-muted mb-4 space-y-0.5">
              <div>Platform fee ({(Number(feeBps) / 100).toFixed(2)}%): {formatUnits(platformFeeAmount, tokenOut?.decimals ?? 18)} {tokenOut?.symbol}</div>
              <div>Min received: {formatUnits(minOut, tokenOut?.decimals ?? 18)} {tokenOut?.symbol}</div>
            </div>
          )}

          {!hasPool && tokenIn && tokenOut && <p className="text-sm text-red-400 mb-4">No pool found for this pair (checked 0.05%, 0.3%, 1%).</p>}

          <Button onClick={handleSwap} disabled={!hasPool || parsedAmountIn === 0n || isPending || isConfirming}>
            {isPending || isConfirming ? "Swapping..." : "Swap"}
          </Button>

          {isSuccess && <p className="text-green-lite text-sm mt-3">Swap confirmed.</p>}
        </Panel>
      </main>
    </PageChrome>
  );
}
