"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { useAccount, useSendTransaction, useWaitForTransactionReceipt, useSwitchChain } from "wagmi";
import { createPublicClient, formatUnits, http } from "viem";
import { useBridgeQuote, BridgeChain, BridgeToken } from "@/hooks/useBridgeQuote";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { getChainConfigByChainId } from "@/config/chains";
import { maybeClaimSwapBridgeFees } from "@/lib/feeClaim";

const ROBINHOOD_CHAIN_ID = 4663;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// Chains whose native gas token isn't ETH — Across only ever bridges an ETH
// input into these as the wrapped ERC-20 (symbol "WETH"), never as the
// chain's own native gas token (confirmed against Across's own
// available-routes: every route into these chains from an ETH/WETH origin
// terminates at the same WETH contract, there's no ETH-in/native-gas-out
// route at all). Matching on the literal symbol "ETH" here always came up
// empty and surfaced as "can't be routed".
const NON_ETH_GAS_CHAIN_IDS = new Set([137, 56, 43114]); // Polygon, BSC, Avalanche

// Across's /swap/approval response has no top-level outputAmount — the real
// final amount (in the destination token's own decimals) lives on whichever
// step actually terminates the route: steps.destinationSwap when the quote
// needs an extra swap on the destination chain (e.g. ETH -> USDG -> USDC ->
// WETH), or steps.bridge when the bridged asset itself is the final output.
// Reading steps.bridge.outputAmount unconditionally — as this used to do —
// grabbed the intermediate bridge-hop amount (in the bridge token's own
// decimals, e.g. USDG's 6) whenever a destinationSwap leg existed, then
// formatted that with the final output token's decimals (18 for ETH),
// showing an amount roughly 10^12 too small.
function finalStepAmounts(quote: any): { outputAmount?: string; minOutputAmount?: string } {
  return quote?.steps?.destinationSwap ?? quote?.steps?.bridge ?? {};
}

// Gas buffer reserved when a user hits "Max" on a native token, so the
// bridge tx itself doesn't fail from having nothing left to pay gas with.
const EVM_NATIVE_GAS_BUFFER = 2_000_000_000_000_000n; // ~0.002 ETH

export const SUPPORTED_EVM_CHAIN_IDS = new Set([
  1, 42161, 8453, 10, 137, 56, 43114, 59144, 143,
]);

const SUPPORTED_SYMBOLS = ["ETH", "WETH", "USDC", "USDG"];

const ERC20_BALANCE_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

type Direction = "in" | "out"; // "in" = external -> Robinhood, "out" = Robinhood -> external

export function BridgePanel({
  initialExternalChainId,
  initialDirection = "in",
}: {
  initialExternalChainId?: number;
  initialDirection?: Direction;
} = {}) {
  const { address, chainId: connectedChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();

  const { quote, loading, error, getChains, getTokens, fetchQuote, getDepositStatus, toSmallestUnit, reset } = useBridgeQuote();

  const [direction, setDirection] = useState<Direction>(initialDirection);
  const [chains, setChains] = useState<BridgeChain[]>([]);
  const [allChains, setAllChains] = useState<BridgeChain[]>([]); // unfiltered — needed to look up RPC URLs for any chain, including Robinhood
  const [externalChainId, setExternalChainId] = useState<number | null>(initialExternalChainId ?? null);
  const [chainTokens, setChainTokens] = useState<Record<number, BridgeToken[]>>({});
  const [symbol, setSymbol] = useState("ETH");
  const [amount, setAmount] = useState("");
  const [recipientOverride, setRecipientOverride] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();

  const [balanceRaw, setBalanceRaw] = useState<bigint | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [quoteFetchedAt, setQuoteFetchedAt] = useState<number | null>(null);
  const [fillStatus, setFillStatus] = useState<"pending" | "filled" | null>(null);

  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({ hash: txHash });

  // A completed bridge (txHash/fillStatus) belongs to whichever wallet sent
  // it — switching to a different account should land back on the quote
  // form, not leave the previous wallet's "done" state on screen.
  useEffect(() => {
    reset();
    setTxHash(undefined);
    setFillStatus(null);
    setErrorMsg(null);
  }, [address]); // eslint-disable-line react-hooks/exhaustive-deps

  // The bridge itself routes through Across's own contracts, not
  // PlatformFeeRouterV2 — but bridge activity still nudges the same rolling
  // counter as swaps, since Robinhood Chain (origin or destination, always
  // involved either way) is the only chain that router is deployed on.
  useEffect(() => {
    if (isConfirmed) {
      const robinhood = getChainConfigByChainId(ROBINHOOD_CHAIN_ID);
      if (robinhood) maybeClaimSwapBridgeFees(robinhood);
    }
  }, [isConfirmed, txHash]);

  useEffect(() => {
    getChains()
      .then((list) => {
        setAllChains(list);
        const evmOptions = list.filter(
          (c) => c.chainId !== ROBINHOOD_CHAIN_ID && SUPPORTED_EVM_CHAIN_IDS.has(c.chainId)
        );
        setChains(evmOptions);
        if (!externalChainId && evmOptions.length) {
          const preferred = evmOptions.find((c) => c.chainId === (initialExternalChainId ?? 42161)) ?? evmOptions[0];
          setExternalChainId(preferred.chainId);
        }
      })
      .catch((e) => setErrorMsg(e.message));
  }, [getChains, externalChainId]);

  const originChainId = direction === "in" ? externalChainId : ROBINHOOD_CHAIN_ID;
  const destinationChainId = direction === "in" ? ROBINHOOD_CHAIN_ID : externalChainId;

  const externalChainName = chains.find((c) => c.chainId === externalChainId)?.name;
  const originLabel = direction === "in" ? externalChainName ?? "the origin chain" : "Robinhood Chain";
  const destinationLabel = direction === "in" ? "Robinhood Chain" : externalChainName ?? "the destination chain";

  // Origin-tx confirmation only proves the deposit was submitted — funds
  // actually land once a relayer fills on the destination chain. Poll
  // Across's own indexer until it reports "filled" so the UI can close this
  // out as done instead of leaving "should arrive shortly" up forever.
  useEffect(() => {
    if (!isConfirmed || !txHash || !originChainId) return;
    setFillStatus("pending");
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout>;

    const poll = async () => {
      const result = await getDepositStatus(originChainId, txHash);
      if (cancelled) return;
      if (result?.status === "filled") {
        setFillStatus("filled");
      } else {
        timeoutId = setTimeout(poll, 5000);
      }
    };
    poll();

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [isConfirmed, txHash, originChainId, getDepositStatus]);

  // Show the "done" confirmation briefly, then land back on a fresh quote
  // form instead of leaving the completed bridge on screen indefinitely.
  useEffect(() => {
    if (fillStatus !== "filled") return;
    const t = setTimeout(() => {
      reset();
      setTxHash(undefined);
      setFillStatus(null);
      setErrorMsg(null);
      setAmount("");
    }, 2500);
    return () => clearTimeout(t);
  }, [fillStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!originChainId || chainTokens[originChainId]) return;
    getTokens(originChainId)
      .then((list) => setChainTokens((prev) => ({ ...prev, [originChainId]: list })))
      .catch((e) => setErrorMsg(e.message));
  }, [originChainId, chainTokens, getTokens]);

  useEffect(() => {
    if (!destinationChainId || chainTokens[destinationChainId]) return;
    getTokens(destinationChainId)
      .then((list) => setChainTokens((prev) => ({ ...prev, [destinationChainId]: list })))
      .catch((e) => setErrorMsg(e.message));
  }, [destinationChainId, chainTokens, getTokens]);

  const originTokens = useMemo(
    () => (originChainId ? (chainTokens[originChainId] ?? []).filter((t) => SUPPORTED_SYMBOLS.includes(t.symbol)) : []),
    [originChainId, chainTokens]
  );
  const destinationTokens = useMemo(
    () => (destinationChainId ? chainTokens[destinationChainId] ?? [] : []),
    [destinationChainId, chainTokens]
  );

  const inputToken = useMemo(() => originTokens.find((t) => t.symbol === symbol), [originTokens, symbol]);

  const outputToken = useMemo(() => {
    if (!inputToken) return undefined;
    let wantedSymbol = inputToken.symbol;
    // ETH is Robinhood Chain's gas token — every inbound bridge lands as ETH
    // there regardless of what asset was sent, rather than a stablecoin the
    // user would then have to swap for gas separately.
    if (destinationChainId === ROBINHOOD_CHAIN_ID) wantedSymbol = "ETH";
    if (inputToken.symbol === "USDG" && destinationChainId !== ROBINHOOD_CHAIN_ID) wantedSymbol = "USDC";
    if (wantedSymbol === "ETH" && destinationChainId !== null && NON_ETH_GAS_CHAIN_IDS.has(destinationChainId)) {
      wantedSymbol = "WETH";
    }
    return destinationTokens.find((t) => t.symbol === wantedSymbol);
  }, [inputToken, destinationTokens, destinationChainId]);

  // Where funds actually land — defaults to the connected wallet, overridable.
  const recipientAddress = recipientOverride || address || "";

  // Query the origin chain's own public RPC directly via viem, rather than
  // depending on wagmi's global config having every external chain registered.
  // Also reruns once a bridge tx confirms (isConfirmed) — otherwise the
  // balance shown stays stale (pre-bridge) since none of the other deps
  // change just because a transaction went through.
  useEffect(() => {
    if (!address || !originChainId || !inputToken) {
      setBalanceRaw(null);
      return;
    }

    const rpcUrl = allChains.find((c) => c.chainId === originChainId)?.publicRpcUrl;
    if (!rpcUrl) {
      setBalanceRaw(null);
      return;
    }

    let cancelled = false;
    setBalanceLoading(true);

    const client = createPublicClient({ transport: http(rpcUrl) });
    const isNative = inputToken.address.toLowerCase() === ZERO_ADDRESS;

    const fetchBalance = isNative
      ? client.getBalance({ address: address as `0x${string}` })
      : client.readContract({
          address: inputToken.address as `0x${string}`,
          abi: ERC20_BALANCE_ABI,
          functionName: "balanceOf",
          args: [address as `0x${string}`],
        });

    fetchBalance
      .then((raw) => {
        if (!cancelled) setBalanceRaw(raw as bigint);
      })
      .catch(() => {
        if (!cancelled) setBalanceRaw(null);
      })
      .finally(() => {
        if (!cancelled) setBalanceLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [address, originChainId, inputToken, allChains, isConfirmed]);

  const balanceFormatted = useMemo(() => {
    if (balanceRaw == null || !inputToken) return null;
    return formatUnits(balanceRaw, inputToken.decimals);
  }, [balanceRaw, inputToken]);

  function handleMax() {
    if (balanceRaw == null || !inputToken) return;
    const isNative = inputToken.address.toLowerCase() === ZERO_ADDRESS;
    const buffer = isNative ? EVM_NATIVE_GAS_BUFFER : 0n;
    const usable = balanceRaw > buffer ? balanceRaw - buffer : 0n;
    setAmount(formatUnits(usable, inputToken.decimals));
    reset();
  }

  function toggleDirection() {
    setDirection((d) => (d === "in" ? "out" : "in"));
    setSymbol("ETH");
    reset();
    setTxHash(undefined);
    setFillStatus(null);
  }

  async function handleGetQuote() {
    setErrorMsg(null);
    reset();

    if (!address) {
      setErrorMsg("Connect your wallet first.");
      return;
    }
    if (!recipientAddress) {
      setErrorMsg("Enter a destination address.");
      return;
    }
    if (!amount || Number(amount) <= 0) {
      setErrorMsg("Enter a valid amount.");
      return;
    }
    if (!originChainId || !destinationChainId || !inputToken) {
      setErrorMsg("Select an asset first.");
      return;
    }
    if (!outputToken) {
      setErrorMsg(`${inputToken.symbol} can't be routed to ${destinationLabel} right now — try a different asset.`);
      return;
    }

    try {
      await getFreshQuote();
    } catch (e: any) {
      const msg: string = e.message ?? "Failed to fetch quote";
      setErrorMsg(/insufficient balance/i.test(msg) ? `Not enough ${symbol} in this wallet for that amount.` : msg);
    }
  }

  // Across's quotes bake short-lived deadline parameters directly into the
  // returned calldata — if too much time passes between fetching a quote and
  // it actually landing on-chain (reviewing the screen, wallet-confirmation
  // delay, an approval tx that needs to be mined first...), the deposit
  // reverts with InvalidQuoteTimestamp(). Re-fetches a guaranteed-fresh quote
  // using the same params rather than trusting however old the current one is.
  async function getFreshQuote() {
    const smallestAmount = toSmallestUnit(amount, inputToken!.decimals);
    const fresh = await fetchQuote({
      originChainId: originChainId!,
      destinationChainId: destinationChainId!,
      inputToken: inputToken!.address,
      outputToken: outputToken!.address,
      amount: smallestAmount,
      depositor: address!,
      recipient: recipientAddress,
    });
    setQuoteFetchedAt(Date.now());
    return fresh;
  }

  // quoteExpiryTimestamp governs the DEPOSIT's own on-chain validity window,
  // which Across sets generously (seen an hour+ out) — nowhere near tight
  // enough to guarantee a route that includes an upfront swap (any
  // non-directly-bridgeable input, e.g. native ETH) still executes. That
  // swap's minAmountOut is baked in at quote time from the market price then;
  // once real price drifts past whatever slippage tolerance was used, the
  // swap step itself reverts with SwapFailed() — no on-chain timestamp check
  // involved, so quoteExpiryTimestamp alone never catches it (confirmed: a
  // ~1hr-old-but-not-yet-"expired" quote failed this way in practice). Treat
  // any quote older than 45s as stale too, on top of the expiry check.
  const QUOTE_MAX_AGE_MS = 45_000;
  const isQuoteStale = (q: { quoteExpiryTimestamp?: number }, fetchedAt: number | null) =>
    !q.quoteExpiryTimestamp ||
    Math.floor(Date.now() / 1000) >= q.quoteExpiryTimestamp - 30 ||
    fetchedAt === null ||
    Date.now() - fetchedAt > QUOTE_MAX_AGE_MS;

  async function handleBridge() {
    if (!quote || !originChainId || !inputToken) return;
    setErrorMsg(null);

    try {
      let activeQuote = quote;
      let activeFetchedAt = quoteFetchedAt;
      if (isQuoteStale(activeQuote, activeFetchedAt)) {
        activeQuote = await getFreshQuote();
        activeFetchedAt = Date.now();
      }

      if (connectedChainId !== originChainId) {
        await switchChainAsync({ chainId: originChainId });
      }

      for (const approvalTx of activeQuote.approvalTxns ?? []) {
        await sendTransactionAsync({
          to: approvalTx.to as `0x${string}`,
          data: approvalTx.data as `0x${string}`,
        });
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }

      // Approvals (if any) can take a while to land — re-check freshness
      // once more right before the actual swap/bridge submission, the
      // highest-risk point for a now-stale quote.
      if (isQuoteStale(activeQuote, activeFetchedAt)) {
        activeQuote = await getFreshQuote();
        activeFetchedAt = Date.now();
      }

      const hash = await sendTransactionAsync({
        to: activeQuote.swapTx.to as `0x${string}`,
        data: activeQuote.swapTx.data as `0x${string}`,
        value: activeQuote.swapTx.value ? BigInt(activeQuote.swapTx.value) : 0n,
      });
      setFillStatus(null);
      setTxHash(hash);
    } catch (e: any) {
      const rawMsg: string = e?.shortMessage ?? e?.message ?? "";
      if (/SwapFailed/i.test(rawMsg)) {
        setErrorMsg("Price moved before this could confirm. Get a new quote and try again.");
        reset();
        setQuoteFetchedAt(null);
      } else {
        setErrorMsg(rawMsg || "Bridge transaction failed");
      }
    }
  }

  const outputPreview =
    quote && outputToken
      ? formatUnits(
          BigInt(finalStepAmounts(quote).minOutputAmount ?? finalStepAmounts(quote).outputAmount ?? "0"),
          outputToken.decimals
        )
      : null;

  return (
    <div className="max-w-md mx-auto rounded-panel border border-line bg-grad-panel p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display font-bold uppercase tracking-wide text-lg">
          {direction === "in" ? "Bridge to Robinhood Chain" : "Bridge from Robinhood Chain"}
        </h2>
        <button
          onClick={toggleDirection}
          className="text-sm px-2 py-1 rounded-lg border border-line text-muted hover:text-green hover:border-green transition-colors"
          title="Reverse direction"
        >
          <ArrowLeftRight size={15} />
        </button>
      </div>

      <div className="space-y-2">
        <label className="text-sm text-muted">{direction === "in" ? "From" : "To"}</label>
        <select
          className="w-full rounded-lg bg-bg/60 border border-line p-2 text-cream outline-none focus:border-green [&>option]:bg-panel [&>option]:text-cream"
          value={externalChainId ?? ""}
          onChange={(e) => {
            setExternalChainId(Number(e.target.value));
            reset();
          }}
        >
          {chains.map((c) => (
            <option key={c.chainId} value={c.chainId} className="bg-panel text-cream">
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-2">
        <label className="text-sm text-muted">Asset</label>
        <div className="flex gap-2 flex-wrap">
          {originTokens.map((t) => (
            <button
              key={t.symbol}
              onClick={() => {
                setSymbol(t.symbol);
                reset();
              }}
              className={`px-3 py-1 rounded-lg text-sm border transition-colors ${
                symbol === t.symbol ? "border-green text-green" : "border-line text-muted hover:border-green/50"
              }`}
            >
              {t.symbol}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="text-sm text-muted">Amount</label>
          <span className="text-xs text-muted/70">
            {balanceLoading
              ? <Skeleton className="inline-block h-3 w-24 align-middle" />
              : balanceFormatted != null
              ? (
                <>
                  Balance: {Number(balanceFormatted).toFixed(6)} {symbol}{" "}
                  <button onClick={handleMax} className="text-green hover:underline ml-1">
                    Max
                  </button>
                </>
              )
              : "—"}
          </span>
        </div>
        <input
          type="number"
          min="0"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            reset();
          }}
          placeholder="0.0"
          className="w-full rounded-lg bg-bg/60 border border-line p-2 text-cream font-mono outline-none focus:border-green"
        />
      </div>

      {!quote && (
        <Button variant="green" onClick={handleGetQuote} disabled={loading || !amount}>
          {loading ? "Fetching quote…" : "Get quote"}
        </Button>
      )}

      {quote && (
        <div className="rounded-lg bg-bg/60 border border-line p-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-muted">You send</span>
            <span className="font-mono text-cream">{amount} {symbol}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Platform fee (0.3%)</span>
            <span className="text-cream">included in output</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Estimated fill time</span>
            <span className="font-mono text-cream">~{(quote as any).expectedFillTime ?? (quote as any).estimatedFillTimeSec}s</span>
          </div>
          <div className="flex justify-between font-bold">
            <span className="text-muted font-normal">You receive (min.)</span>
            <span className="font-mono text-green-lite">{outputPreview ?? "—"} {outputToken?.symbol}</span>
          </div>
        </div>
      )}

      {errorMsg && <p className="text-sm text-red-400">{errorMsg}</p>}
      {error && !errorMsg && <p className="text-sm text-red-400">{error}</p>}

      {quote && !txHash && (
        <Button variant="green" onClick={handleBridge} disabled={loading}>
          Confirm bridge
        </Button>
      )}

      {txHash && (
        <div className="text-sm space-y-1">
          {isConfirming && <p className="text-muted">Confirming on {originLabel}…</p>}
          {isConfirmed && fillStatus !== "filled" && (
            <p className="text-muted">Bridge submitted — waiting for it to land on {destinationLabel} (usually a few seconds)…</p>
          )}
          {isConfirmed && fillStatus === "filled" && (
            <p className="text-green-lite">✓ Done — funds have arrived on {destinationLabel}.</p>
          )}
        </div>
      )}
    </div>
  );
}
