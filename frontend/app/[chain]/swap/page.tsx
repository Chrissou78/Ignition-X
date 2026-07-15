"use client";

import { useState, useMemo } from "react";
import { useParams } from "next/navigation";
import { useAccount, useReadContract, useReadContracts, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseUnits, formatUnits } from "viem";
import { getChainConfig } from "@/config/chains";
import { quoterAbi, factoryAbi, poolAbi, platformFeeRouterAbi, wethAbi } from "@/config/abis";
import { useTokenList, TokenListEntry, NATIVE_ETH_ADDRESS } from "@/hooks/useTokenList";
import { useTokenBalance } from "@/hooks/useTokenBalance";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { PriceChart } from "@/components/swap/PriceChart";
import { AdBanner } from "@/components/AdBanner";
import { TokenSelector } from "@/components/swap/TokenSelector";
import { SlippageSettings, useSlippage } from "@/components/swap/SlippageSettings";
import { formatTokenAmount, formatNumber } from "@/lib/format";

const FEE_TIERS = [500, 3000, 10000] as const;
const NATIVE_GAS_BUFFER = "0.0005"; // reserved so a native-ETH MAX click doesn't leave zero gas for the tx itself

export default function SwapPage() {
  const { chain } = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(chain);
  const { address } = useAccount();
  const { slippage, setSlippage } = useSlippage();
  const { tokens: tokenList } = useTokenList(chainConfig);

  const nativeEntry = tokenList.find((t) => t.isNative) ?? null;
  const wethEntry = tokenList.find((t) => t.address.toLowerCase() === chainConfig?.wethAddress.toLowerCase()) ?? null;

  const [tokenIn, setTokenIn] = useState<TokenListEntry | null>(null);
  const [tokenOut, setTokenOut] = useState<TokenListEntry | null>(null);
  const [amountIn, setAmountIn] = useState("");

  useMemo(() => {
    if (!tokenIn && nativeEntry) setTokenIn(nativeEntry);
    if (!tokenOut && tokenList.length > 1) {
      setTokenOut(tokenList.find((t) => !t.isNative && t.address !== wethEntry?.address) ?? null);
    }
  }, [tokenList, nativeEntry, wethEntry]);

  const tokenInBalance = useTokenBalance(tokenIn);

  // Only for pool discovery / quoting — Uniswap pools only ever exist against
  // the real WETH contract, never against our UI's native-ETH placeholder address.
  const poolLookupAddress = (t: TokenListEntry | null): `0x${string}` | undefined =>
    t?.isNative ? chainConfig?.wethAddress : t?.address;

  // --- Wrap/unwrap detection (native ETH <-> WETH), fully separate from pool swaps ---
  const isWethTarget = (t: TokenListEntry | null) => t?.address.toLowerCase() === chainConfig?.wethAddress.toLowerCase();
  const isWrapPair =
    (!!tokenIn?.isNative && isWethTarget(tokenOut)) ||
    (!!tokenOut?.isNative && isWethTarget(tokenIn));
  const isWrapping = !!tokenIn?.isNative; // true = ETH -> WETH (deposit), false = WETH -> ETH (withdraw)

  // --- Regular pool-swap plumbing (skipped entirely when isWrapPair) ---
  const isEthIn = !!tokenIn?.isNative; // native ETH pays via msg.value through the fee router
  const projectToken = tokenIn?.isNative ? tokenOut : tokenOut?.isNative ? tokenIn : tokenOut;
  const wethSideToken = tokenIn?.isNative || tokenOut?.isNative ? wethEntry : (isEthIn ? tokenIn : tokenOut);
  const projectTokenIsToken0 =
    !!projectToken && !!wethSideToken && BigInt(projectToken.address) < BigInt(wethSideToken.address);

  const { data: poolResults } = useReadContracts({
    contracts: tokenIn && tokenOut && chainConfig && !isWrapPair
      ? FEE_TIERS.map((fee) => ({
          address: chainConfig.uniswapFactoryAddress,
          abi: factoryAbi,
          functionName: "getPool" as const,
          args: [
            tokenIn.isNative ? chainConfig.wethAddress : tokenIn.address,
            tokenOut.isNative ? chainConfig.wethAddress : tokenOut.address,
            fee,
          ] as const,
        }))
      : [],
    query: { enabled: !!tokenIn && !!tokenOut && !!chainConfig && !isWrapPair },
  });

  const candidatePools = useMemo(() => {
    if (!poolResults) return [];
    return FEE_TIERS
      .map((fee, i) => {
        const r = poolResults[i];
        if (r?.status === "success" && r.result !== "0x0000000000000000000000000000000000000000") {
          return { pool: r.result as `0x${string}`, fee };
        }
        return null;
      })
      .filter((x): x is { pool: `0x${string}`; fee: number } => x !== null);
  }, [poolResults]);

  const { data: liquidityResults } = useReadContracts({
    contracts: candidatePools.map((c) => ({
      address: c.pool,
      abi: poolAbi,
      functionName: "liquidity" as const,
    })),
    query: { enabled: candidatePools.length > 0 },
  });

  const foundTier = useMemo(() => {
    if (!liquidityResults || candidatePools.length === 0) return null;
    // Prefer the pool with the highest actual liquidity, not just the first
    // fee tier where a (possibly empty, decoy) pool happens to exist.
    let best: { pool: `0x${string}`; fee: number; liquidity: bigint } | null = null;
    candidatePools.forEach((c, i) => {
      const r = liquidityResults[i];
      const liq = r?.status === "success" ? (r.result as bigint) : 0n;
      if (liq > 0n && (!best || liq > best.liquidity)) {
        best = { pool: c.pool, fee: c.fee, liquidity: liq };
      }
    });
    return best;
  }, [liquidityResults, candidatePools]);

  const poolAddress = foundTier?.pool;
  const hasPool = !!foundTier;
  const activeFee = foundTier?.fee ?? 3000;

  const { data: slot0 } = useReadContract({
    address: poolAddress as `0x${string}`, abi: poolAbi, functionName: "slot0",
    query: { enabled: hasPool && !isWrapPair, refetchInterval: 6000 },
  });

  const parsedAmountIn = useMemo(() => {
    try { return amountIn && tokenIn ? parseUnits(amountIn, tokenIn.decimals) : 0n; } catch { return 0n; }
  }, [amountIn, tokenIn]);

  const { data: quote, error: quoteError } = useReadContract({
    address: chainConfig?.quoterV2Address,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: tokenIn && tokenOut ? [{
      tokenIn: tokenIn.isNative ? chainConfig!.wethAddress : tokenIn.address,
      tokenOut: tokenOut.isNative ? chainConfig!.wethAddress : tokenOut.address,
      amountIn: parsedAmountIn,
      fee: activeFee,
      sqrtPriceLimitX96: 0n,
    }] : undefined,
    query: { enabled: hasPool && parsedAmountIn > 0n && !isWrapPair },
  });

  const { data: feeBps } = useReadContract({
    address: chainConfig?.platformFeeRouterAddress, abi: platformFeeRouterAbi, functionName: "swapFeeBps",
    query: { enabled: !!chainConfig?.platformFeeRouterAddress && !isWrapPair },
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

  const handleWrap = () => {
    if (!chainConfig || parsedAmountIn === 0n) return;
    if (isWrapping) {
      writeContract({
        address: chainConfig.wethAddress,
        abi: wethAbi,
        functionName: "deposit",
        value: parsedAmountIn,
      });
    } else {
      writeContract({
        address: chainConfig.wethAddress,
        abi: wethAbi,
        functionName: "withdraw",
        args: [parsedAmountIn],
      });
    }
  };

  const flipTokens = () => {
    const nextIn = tokenOut;
    const nextOut = tokenIn;
    setTokenIn(nextIn);
    setTokenOut(nextOut);
    if (isWrapPair) {
      setAmountIn(amountIn);
    } else if (netOut > 0n && tokenOut) {
      setAmountIn(formatUnits(netOut, tokenOut.decimals));
    } else {
      setAmountIn("");
    }
  };

  const setPercentAmount = (pct: number) => {
    if (!tokenIn || tokenInBalance === 0n) return;
    let amount = (tokenInBalance * BigInt(pct)) / 100n;
    // Leave a small buffer of native ETH for gas when the user hits MAX on the gas token,
    // otherwise the transaction itself would have nothing left to pay fees with.
    if (pct === 100 && tokenIn.isNative) {
      const buffer = parseUnits(NATIVE_GAS_BUFFER, tokenIn.decimals);
      amount = amount > buffer ? amount - buffer : 0n;
    }
    setAmountIn(formatUnits(amount, tokenIn.decimals));
  };

  if (!chainConfig) return null;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-3xl mx-auto px-4 pt-28 pb-16 space-y-4">
        <AdBanner chainId={chainConfig.chainId} />

        <Panel>
          <PriceChart
            poolAddress={hasPool && !isWrapPair ? (poolAddress as `0x${string}`) : undefined}
            projectTokenIsToken0={projectTokenIsToken0}
            projectTokenAddress={projectToken?.address}
            chainSlug={chainConfig.slug}
          />
          {slot0 && (
            <div className="grid grid-cols-2 gap-3 mt-3 text-sm border-t border-line pt-3">
              <div><span className="text-muted">Current tick</span><div className="font-mono text-cream">{slot0[1]}</div></div>
              <div><span className="text-muted">Fee tier</span><div className="font-mono text-cream">{(activeFee / 10000).toFixed(2)}%</div></div>
            </div>
          )}
        </Panel>

        <Panel>
          <h1 className="font-display text-2xl text-gold-lite mb-4">{isWrapPair ? (isWrapping ? "Wrap" : "Unwrap") : "Swap"}</h1>

          <div className="border border-line rounded-xl p-3 mb-3">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-muted">You pay</span>
              <TokenSelector chain={chainConfig} value={tokenIn} onSelect={setTokenIn} />
            </div>
            <input
              className="w-full bg-transparent text-2xl outline-none"
              placeholder="0.0"
              value={amountIn}
              onChange={(e) => setAmountIn(e.target.value)}
            />
            <div className="flex gap-2 mt-2">
              {[10, 25, 50].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setPercentAmount(pct)}
                  disabled={!tokenIn || tokenInBalance === 0n}
                  className="text-xs px-2 py-1 rounded-md border border-line text-muted hover:border-gold hover:text-gold-lite disabled:opacity-40"
                >
                  {pct}%
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPercentAmount(100)}
                disabled={!tokenIn || tokenInBalance === 0n}
                className="text-xs px-2 py-1 rounded-md border border-line text-muted hover:border-gold hover:text-gold-lite disabled:opacity-40"
              >
                MAX
              </button>
            </div>
          </div>

          <div className="flex justify-center -my-2 relative z-10">
            <button
              type="button"
              onClick={flipTokens}
              disabled={!tokenIn || !tokenOut}
              className="bg-bg-2 border border-line rounded-full p-2 hover:border-gold hover:rotate-180 transition-transform disabled:opacity-40"
              aria-label="Flip tokens"
            >
              ↓↑
            </button>
          </div>

          <div className="border border-line rounded-xl p-3 mb-3">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-muted">You receive</span>
              <TokenSelector chain={chainConfig} value={tokenOut} onSelect={setTokenOut} />
            </div>
            <div className="text-2xl text-muted">
              {isWrapPair
                ? (amountIn || "0.0")
                : (netOut > 0n ? formatTokenAmount(netOut, tokenOut?.decimals ?? 18, 6) : "0.0")}
            </div>
          </div>

          {!isWrapPair && <div className="mb-4"><SlippageSettings slippage={slippage} setSlippage={setSlippage} /></div>}

          {!isWrapPair && rate !== null && tokenIn && tokenOut && (
            <p className="text-xs text-muted mb-2">
              1 {tokenIn.symbol} ≈ {formatNumber(rate, 6)} {tokenOut.symbol}
            </p>
          )}

          {isWrapPair && (
            <p className="text-xs text-muted mb-2">
              1:1 conversion, no slippage, no platform fee — this calls the WETH contract directly.
            </p>
          )}

          {!isWrapPair && feeBps !== undefined && grossOut > 0n && (
            <div className="text-xs text-muted mb-4 space-y-0.5">
              <div>Platform fee ({(Number(feeBps) / 100).toFixed(2)}%): {formatTokenAmount(platformFeeAmount, tokenOut?.decimals ?? 18, 6)} {tokenOut?.symbol}</div>
              <div>Min received: {formatTokenAmount(minOut, tokenOut?.decimals ?? 18, 6)} {tokenOut?.symbol}</div>
            </div>
          )}

          {!isWrapPair && quoteError && parsedAmountIn > 0n && (
            <p className="text-sm text-red-400 mb-4">Quote failed: {quoteError.message}</p>
          )}

          {!isWrapPair && !hasPool && tokenIn && tokenOut && <p className="text-sm text-red-400 mb-4">No pool found for this pair (checked 0.05%, 0.3%, 1%).</p>}

          {isWrapPair ? (
            <Button onClick={handleWrap} disabled={parsedAmountIn === 0n || isPending || isConfirming}>
              {isPending || isConfirming ? "Processing..." : isWrapping ? "Wrap ETH" : "Unwrap WETH"}
            </Button>
          ) : (
            <Button onClick={handleSwap} disabled={!hasPool || parsedAmountIn === 0n || isPending || isConfirming}>
              {isPending || isConfirming ? "Swapping..." : "Swap"}
            </Button>
          )}

          {isSuccess && <p className="text-green-lite text-sm mt-3">{isWrapPair ? (isWrapping ? "Wrap" : "Unwrap") : "Swap"} confirmed.</p>}
        </Panel>
      </main>
    </PageChrome>
  );
}
