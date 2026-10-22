"use client";

import { useEffect, useState } from "react";
import {
  useAccount,
  useBalance,
  useConfig,
  useSwitchChain,
  useReadContract,
  useWriteContract,
  useWaitForTransactionReceipt,
  usePublicClient,
} from "wagmi";
import { getAccount } from "wagmi/actions";
import { parseEther, formatEther } from "viem";
import { Check, Pencil } from "lucide-react";
import { erc20Abi, swapRouter02Abi, quoterAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { useRecordOwnTrade } from "@/hooks/useOwnActivity";
import { v1TradeFromReceipt } from "@/lib/ownTrades";

const POOL_FEE = 10000;
const DEFAULT_PERCENTAGES = [10, 25, 50, 100];
const SLIPPAGE_PRESETS_BPS = [100, 500, 1000]; // 1%, 5%, 10%
const DEFAULT_SLIPPAGE_BPS = 500; // 5% — sensible default for bonding-curve tokens
const QUOTE_DEBOUNCE_MS = 350;

export function BuySellPanel({
  chain,
  tokenAddress,
  price,
  wethUsdPrice,
  poolAddress,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
  price: number | null;
  wethUsdPrice: number | undefined;
  // The launch's V3 pool (launches.pool_address): only its Swap counts when the own-trade overlay reads a receipt.
  poolAddress?: string | null;
}) {
  const { address, isConnected } = useAccount();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [percentages, setPercentages] = useState(DEFAULT_PERCENTAGES);
  const [editingPct, setEditingPct] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SLIPPAGE_BPS);
  const [editingSlippage, setEditingSlippage] = useState(false);

  const routerAddress = chain.swapRouterAddress;
  const isBuy = side === "buy";
  const tokenIn = isBuy ? chain.wethAddress : tokenAddress;
  const tokenOut = isBuy ? tokenAddress : chain.wethAddress;

  const wagmiConfig = useConfig();
  const { switchChainAsync } = useSwitchChain();
  const ensureCorrectChain = async () => {
    // The wallet's chain at call time (useChainId ignores chains outside the wagmi config).
    if (getAccount(wagmiConfig).chainId !== chain.chainId) {
      await switchChainAsync({ chainId: chain.chainId });
    }
  };

  const nativeBalance = useBalance({ address, chainId: chain.chainId, query: { enabled: isBuy && !!address } });

  const { data: tokenBalance, refetch: refetchTokenBalance } = useReadContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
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
    chainId: chain.chainId,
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

  const handleSlippageEdit = (value: string) => {
    const pct = Math.min(Math.max(Number(value) || 0, 0.1), 50); // 0.1%–50% guardrails
    setSlippageBps(Math.round(pct * 100));
  };

  const handleSideChange = (next: "buy" | "sell") => {
    setSide(next);
    setAmount("");
    setErrorMsg(null);
  };

  let amountWei = 0n;
  try {
    amountWei = amount ? parseEther(amount) : 0n;
  } catch {
    amountWei = 0n;
  }

  // Debounce the amount used for quoting so we don't hammer the RPC on every
  // keystroke — the actual swap still uses the live `amountWei`, only the
  // quote fetch trails behind slightly.
  const [debouncedAmountWei, setDebouncedAmountWei] = useState(0n);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedAmountWei(amountWei), QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [amountWei]);

  // Live quote from QuoterV2 — this is a static call (eth_call), no gas, no
  // signature required. Used purely to derive amountOutMinimum below.
  const {
    data: quoteData,
    isFetching: isQuoting,
    error: quoteError,
  } = useReadContract({
    address: chain.quoterV2Address,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [{
      tokenIn,
      tokenOut,
      amountIn: debouncedAmountWei,
      fee: POOL_FEE,
      sqrtPriceLimitX96: 0n,
    }],
    chainId: chain.chainId,
    query: { enabled: debouncedAmountWei > 0n },
  });

  const quotedAmountOut = quoteData ? (quoteData as readonly [bigint, bigint, number, bigint])[0] : undefined;

  // Fix C2: amountOutMinimum is derived from the live quote minus the
  // user-selected slippage tolerance, instead of being hardcoded to 0.
  // 0 previously meant "accept any output amount", which is a direct
  // sandwich-attack vector.
  const amountOutMinimum = quotedAmountOut !== undefined
    ? (quotedAmountOut * BigInt(10_000 - slippageBps)) / 10_000n
    : undefined;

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
  const { isLoading: isSwapConfirming, isSuccess: swapSucceeded, data: swapReceipt } = useWaitForTransactionReceipt({
    hash: swapHash,
    query: { enabled: !!swapHash },
  });
  const publicClient = usePublicClient({ chainId: chain.chainId });
  const recordOwnTrade = useRecordOwnTrade();

  useEffect(() => {
    if (approveError) setErrorMsg(approveError.message.split("\n")[0]);
  }, [approveError]);
  useEffect(() => {
    if (swapError) setErrorMsg(swapError.message.split("\n")[0]);
  }, [swapError]);
  useEffect(() => {
    if (quoteError && debouncedAmountWei > 0n) {
      setErrorMsg("No route found for this pair/amount.");
    }
  }, [quoteError, debouncedAmountWei]);

  useEffect(() => {
    if (approveSucceeded) {
      refetchAllowance();
      resetApprove();
      setErrorMsg(null);
    }
  }, [approveSucceeded, refetchAllowance, resetApprove]);

  useEffect(() => {
    if (swapSucceeded) {
      // The trade just confirmed goes into this session's own-activity store from its receipt, so the trades list
      // shows it and the holders list shows the wallet's new balance now rather than when the indexer has them
      // (see hooks/useOwnActivity.ts). Best effort: if anything here fails the trade appears when indexed.
      if (swapReceipt && swapReceipt.status === "success" && address) {
        const trade = poolAddress
          ? v1TradeFromReceipt(swapReceipt, {
              token: tokenAddress,
              weth: chain.wethAddress,
              pool: poolAddress,
              router: chain.platformFeeRouterV2Address,
              side,
              wallet: address,
            })
          : null;
        // The balance at the trade's own block, never "latest": a node a block behind would answer with the balance
        // from before the trade, which the overlay would then hold over the indexed figure.
        const readBalance = publicClient
          ? (publicClient.readContract({
              address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [address], blockNumber: swapReceipt.blockNumber,
            }) as Promise<bigint>)
          : Promise.reject(new Error("no client"));
        const chainId = chain.chainId;
        readBalance
          .then((bal) =>
            recordOwnTrade(chainId, tokenAddress, trade, {
              wallet: address,
              amount: Number(formatEther(bal)),
              at: Date.now(),
              txHash: swapReceipt.transactionHash,
              blockNumber: swapReceipt.blockNumber.toString(),
            }),
          )
          .catch(() => recordOwnTrade(chainId, tokenAddress, trade, null));
      }
      refetchAllowance();
      refetchTokenBalance();
      nativeBalance.refetch();
      resetSwap();
      setAmount("");
      setErrorMsg(null);
    }
  }, [swapSucceeded, refetchAllowance, refetchTokenBalance, resetSwap]);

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
    if (amountOutMinimum === undefined) {
      setErrorMsg("Waiting for a fresh quote — try again in a moment.");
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
          amountOutMinimum,
          sqrtPriceLimitX96: 0n,
        }],
        value: isBuy ? amountWei : 0n,
        chainId: chain.chainId,
      });
    } catch (e: any) {
      setErrorMsg(e?.shortMessage ?? e?.message?.split("\n")[0] ?? "Failed to switch network.");
    }
  };

  const canSwap = amountWei > 0n && amountOutMinimum !== undefined && !isQuoting;

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-5">
      <div className="flex gap-1 mb-4 bg-bg/70 border border-line rounded-2xl p-1">
        <button
          onClick={() => handleSideChange("buy")}
          className={`flex-1 py-2.5 rounded-xl text-sm font-extrabold transition-all ${side === "buy" ? "bg-grad-green text-[#06110B] shadow-greenGlow" : "text-muted"}`}
        >
          Buy
        </button>
        <button
          onClick={() => handleSideChange("sell")}
          className={`flex-1 py-2.5 rounded-xl text-sm font-extrabold transition-all ${side === "sell" ? "bg-gradient-to-b from-down to-[#c8323f] text-white shadow-[0_0_24px_-8px_rgba(255,90,110,0.5)]" : "text-muted"}`}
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
        className="w-full bg-bg/70 border border-line rounded-full px-4 py-3 mb-2 outline-none focus:border-silver font-mono"
      />

      <div className="flex gap-2 mb-3 items-center">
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
              className="flex-1 text-xs font-bold py-1.5 rounded-full border border-line text-muted hover:text-chrome hover:border-silver transition-colors"
            >
              {pct}%
            </button>
          )
        )}
        <button onClick={() => setEditingPct(!editingPct)} className="text-xs text-muted hover:text-chrome px-1">
          {editingPct ? <Check size={13} /> : <Pencil size={13} />}
        </button>
      </div>

      {/* Slippage tolerance selector — feeds amountOutMinimum above (fix C2) */}
      <div className="flex justify-between items-center mb-2 text-xs text-muted">
        <span>Slippage tolerance</span>
        <div className="flex gap-1 items-center">
          {editingSlippage ? (
            <input
              value={(slippageBps / 100).toString()}
              onChange={(e) => handleSlippageEdit(e.target.value)}
              className="w-14 text-center bg-bg/70 border border-line rounded-full text-xs py-1 font-mono"
            />
          ) : (
            SLIPPAGE_PRESETS_BPS.map((bps) => (
              <button
                key={bps}
                onClick={() => setSlippageBps(bps)}
                className={`px-2 py-1 rounded-full border text-xs font-bold ${
                  slippageBps === bps ? "border-silver text-chrome" : "border-line text-muted hover:text-chrome"
                }`}
              >
                {bps / 100}%
              </button>
            ))
          )}
          <button onClick={() => setEditingSlippage(!editingSlippage)} className="text-muted hover:text-chrome px-1">
            {editingSlippage ? <Check size={13} /> : <Pencil size={13} />}
          </button>
        </div>
      </div>

      {amountWei > 0n && (
        <div className="text-xs text-muted mb-3 text-center">
          {isQuoting
            ? "Fetching quote…"
            : quotedAmountOut !== undefined
              ? `Min. received: ${formatEther(amountOutMinimum ?? 0n)} ${isBuy ? "tokens" : chain.nativeCurrencyLabel}`
              : quoteError
                ? "No route found."
                : null}
        </div>
      )}

      {isConnected && needsApproval && (
        <div onClick={handleApprove}>
          <Button variant="green" disabled={isApproving || isApproveConfirming}>
            {isApproving || isApproveConfirming ? "Approving…" : "Approve"}
          </Button>
        </div>
      )}

      {isConnected && !needsApproval && (
        <div onClick={handleSwap}>
          <Button variant={isBuy ? "signal" : "danger"} disabled={isSwapping || isSwapConfirming || !canSwap}>
            {isSwapping || isSwapConfirming ? "Swapping…" : side === "buy" ? "Buy" : "Sell"}
          </Button>
        </div>
      )}

      {errorMsg && <p role="alert" className="text-center text-red-400 text-xs mt-3">{errorMsg}</p>}
      {swapSucceeded && (
        <p className="text-center text-green-lite text-sm mt-3 inline-flex items-center gap-1 justify-center w-full">
          <Check size={14} /> Swap confirmed
        </p>
      )}
    </div>
  );
}
