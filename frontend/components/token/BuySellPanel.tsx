"use client";

import { useEffect, useState } from "react";
import {
  useAccount,
  useBalance,
  useChainId,
  useSwitchChain,
  useReadContract,
  useWriteContract,
  useWaitForTransactionReceipt,
} from "wagmi";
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
  price: number | null;
  wethUsdPrice: number | undefined;
}) {
  const { address, isConnected } = useAccount();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [percentages, setPercentages] = useState(DEFAULT_PERCENTAGES);
  const [editingPct, setEditingPct] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const routerAddress = chain.swapRouterAddress;
  const isBuy = side === "buy";
  const tokenIn = isBuy ? chain.wethAddress : tokenAddress;
  const tokenOut = isBuy ? tokenAddress : chain.wethAddress;

  // Chain-mismatch guard. NOTE: ChainUiConfig's numeric chain id field is
  // called `chainId`, not `id` — using `chain.id` here was the actual bug
  // behind "Chain not configured": it silently passed `undefined` to
  // switchChainAsync, which wagmi rejects immediately since `undefined`
  // isn't in the chains array registered in providers.tsx.
  const walletChainId = useChainId();
  const { switchChainAsync } = useSwitchChain();
  const ensureCorrectChain = async () => {
    if (walletChainId !== chain.chainId) {
      await switchChainAsync({ chainId: chain.chainId });
    }
  };

  const nativeBalance = useBalance({ address, query: { enabled: isBuy && !!address } });

  const { data: tokenBalance, refetch: refetchTokenBalance } = useReadContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !isBuy && !!address },
  });

  const {
    data: allowance,
    isLoading: allowanceLoading,
    refetch: refetchAllowance,
  } = useReadContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "allowance",
    args: address ? [address, routerAddress] : undefined,
    query: { enabled: !isBuy && !!address },
  });

  const balanceTokens = isBuy
    ? (nativeBalance.data ? Number(formatEther(nativeBalance.data.value)) : 0)
    : (tokenBalance ? Number(formatEther(tokenBalance as bigint)) : 0);

  const balanceUsd = isBuy
    ? (wethUsdPrice ? balanceTokens * wethUsdPrice : null)
    : (price && wethUsdPrice ? balanceTokens * price * wethUsdPrice : null);

  const rawBalanceWei = isBuy
    ? (nativeBalance.data?.value ?? 0n)
    : ((tokenBalance as bigint | undefined) ?? 0n);

  const handlePercentClick = (pct: number) => {
    const wei = (rawBalanceWei * BigInt(Math.round(pct * 100))) / 10_000n;
    setAmount(formatEther(wei));
  };

  const handlePctEdit = (index: number, value: string) => {
    const n = Math.min(Math.max(Number(value) || 0, 1), 100);
    const next = [...percentages];
    next[index] = n;
    setPercentages(next);
  };

  const handleSideChange = (next: "buy" | "sell") => {
    setSide(next);
    setAmount("");
    setErrorMsg(null);
  };

  const {
    writeContract: approve,
    data: approveHash,
    isPending: isApproving,
    error: approveError,
    reset: resetApprove,
  } = useWriteContract();
  const { isLoading: isApproveConfirming, isSuccess: approveSucceeded } = useWaitForTransactionReceipt({
    hash: approveHash,
    query: { enabled: !!approveHash },
  });

  const {
    writeContract: swap,
    data: swapHash,
    isPending: isSwapping,
    error: swapError,
    reset: resetSwap,
  } = useWriteContract();
  const { isLoading: isSwapConfirming, isSuccess: swapSucceeded } = useWaitForTransactionReceipt({
    hash: swapHash,
    query: { enabled: !!swapHash },
  });

  useEffect(() => {
    if (approveError) setErrorMsg(approveError.message.split("\n")[0]);
  }, [approveError]);
  useEffect(() => {
    if (swapError) setErrorMsg(swapError.message.split("\n")[0]);
  }, [swapError]);

  useEffect(() => {
    if (approveSucceeded) {
      refetchAllowance();
      resetApprove();
      setErrorMsg(null);
    }
  }, [approveSucceeded, refetchAllowance, resetApprove]);

  useEffect(() => {
    if (swapSucceeded) {
      refetchAllowance();
      refetchTokenBalance();
      nativeBalance.refetch();
      resetSwap();
      setAmount("");
      setErrorMsg(null);
    }
  }, [swapSucceeded, refetchAllowance, refetchTokenBalance, resetSwap]);

  let amountWei = 0n;
  try {
    amountWei = amount ? parseEther(amount) : 0n;
  } catch {
    amountWei = 0n;
  }

  const needsApproval =
    !isBuy &&
    amountWei > 0n &&
    (allowanceLoading || allowance === undefined || (allowance as bigint) < amountWei);

  const handleApprove = async () => {
    setErrorMsg(null);
    try {
      await ensureCorrectChain();
      approve({
        address: tokenAddress,
        abi: erc20Abi,
        functionName: "approve",
        args: [routerAddress, amountWei],
        chainId: chain.chainId,
      });
    } catch (e: any) {
      setErrorMsg(e?.shortMessage ?? e?.message?.split("\n")[0] ?? "Failed to switch network.");
    }
  };

  const handleSwap = async () => {
    if (!address) {
      setErrorMsg("Wallet not connected.");
      return;
    }
    if (amountWei === 0n) {
      setErrorMsg("Enter an amount first.");
      return;
    }
    setErrorMsg(null);
    try {
      await ensureCorrectChain();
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
        value: isBuy ? amountWei : 0n,
        chainId: chain.chainId,
      });
    } catch (e: any) {
      setErrorMsg(e?.shortMessage ?? e?.message?.split("\n")[0] ?? "Failed to switch network.");
    }
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-5">
      <div className="flex gap-2 mb-4">
        <button
          onClick={() => handleSideChange("buy")}
          className={`flex-1 py-2 rounded-full text-sm font-bold ${side === "buy" ? "bg-grad-gold text-[#241708]" : "bg-bg/70 text-muted border border-line"}`}
        >
          Buy
        </button>
        <button
          onClick={() => handleSideChange("sell")}
          className={`flex-1 py-2 rounded-full text-sm font-bold ${side === "sell" ? "bg-grad-gold text-[#241708]" : "bg-bg/70 text-muted border border-line"}`}
        >
          Sell
        </button>
      </div>

      <div className="flex justify-between text-xs text-muted mb-1">
        <span>Balance: {balanceTokens.toFixed(4)} {isBuy ? chain.nativeCurrencyLabel : "tokens"}</span>
        <span>{balanceUsd !== null ? ` $${balanceUsd.toFixed(2)}` : ""}</span>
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
          <Button variant="gold" disabled={isApproving || isApproveConfirming}>
            {isApproving || isApproveConfirming ? "Approving…" : "Approve"}
          </Button>
        </div>
      )}

      {isConnected && !needsApproval && (
        <div onClick={handleSwap}>
          <Button variant="gold" disabled={isSwapping || isSwapConfirming || amountWei === 0n}>
            {isSwapping || isSwapConfirming ? "Swapping…" : side === "buy" ? "Buy" : "Sell"}
          </Button>
        </div>
      )}

      {errorMsg && <p role="alert" className="text-center text-red-400 text-xs mt-3">{errorMsg}</p>}
      {swapSucceeded && <p className="text-center text-green-lite text-sm mt-3">Swap confirmed ✓</p>}
    </div>
  );
}
