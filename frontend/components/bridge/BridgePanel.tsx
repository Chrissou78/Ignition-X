"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { useAccount, useSendTransaction, useWaitForTransactionReceipt, useSwitchChain } from "wagmi";
import { createPublicClient, formatUnits, http } from "viem";
import { useWallet, useConnection } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { useBridgeQuote, BridgeChain, BridgeToken } from "@/hooks/useBridgeQuote";
import { useSolanaDeposit } from "@/hooks/useSolanaDeposit";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { getChainConfigByChainId } from "@/config/chains";
import { maybeClaimSwapBridgeFees } from "@/lib/feeClaim";
import { getJupiterQuote, getJupiterSwapInstructions, JupiterQuote, WSOL_MINT } from "@/lib/jupiter";

const ROBINHOOD_CHAIN_ID = 4663;
const SOLANA_CHAIN_ID = 34268394551451;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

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

// Gas buffers reserved when a user hits "Max" on a native token, so the
// bridge tx itself doesn't fail from having nothing left to pay gas with.
const EVM_NATIVE_GAS_BUFFER = 2_000_000_000_000_000n; // ~0.002 ETH
const SOLANA_NATIVE_RENT_BUFFER = 10_000_000n; // ~0.01 SOL

// Across's SVM SpokePool has no notion of swapping — it only accepts specific
// bridgeable SPL tokens (USDC/USDT) as inputToken. Native SOL isn't one of
// them, so a SOL-origin bridge first swaps SOL -> USDC via Jupiter, then
// bridges that USDC, bundled into a single Solana transaction.
const JUPITER_SLIPPAGE_BPS = 50; // 0.5%

// EVM chains only in the standard picker — Solana is offered as a distinct toggle,
// since it needs its own wallet connection and signing path entirely.
const SUPPORTED_EVM_CHAIN_IDS = new Set([
  1, 42161, 8453, 10, 137, 56, 43114, 59144, 143,
]);

const SUPPORTED_SYMBOLS = ["ETH", "WETH", "USDC", "USDG"];
const SOLANA_SUPPORTED_SYMBOLS = ["SOL", "USDC", "USDT"];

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

export function BridgePanel() {
  const { address, chainId: connectedChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();

  const { connection } = useConnection();
  const { publicKey: solanaPublicKey, connected: solanaConnected, disconnect: disconnectSolana } = useWallet();
  const { setVisible: setSolanaModalVisible } = useWalletModal();
  const { deposit: depositFromSolana } = useSolanaDeposit();

  const { quote, loading, error, getChains, getTokens, fetchQuote, toSmallestUnit, reset: resetAcrossQuote } =
    useBridgeQuote();

  const [direction, setDirection] = useState<Direction>("in");
  const [useSolanaOrigin, setUseSolanaOrigin] = useState(false);
  const [chains, setChains] = useState<BridgeChain[]>([]);
  const [allChains, setAllChains] = useState<BridgeChain[]>([]); // unfiltered — needed to look up RPC URLs for any chain, including Robinhood
  const [externalChainId, setExternalChainId] = useState<number | null>(null);
  const [chainTokens, setChainTokens] = useState<Record<number, BridgeToken[]>>({});
  const [symbol, setSymbol] = useState("ETH");
  const [amount, setAmount] = useState("");
  const [recipientOverride, setRecipientOverride] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<`0x${string}` | string | undefined>();
  const [solanaTxSig, setSolanaTxSig] = useState<string | undefined>();

  const [balanceRaw, setBalanceRaw] = useState<bigint | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [quoteFetchedAt, setQuoteFetchedAt] = useState<number | null>(null);
  const [jupiterQuote, setJupiterQuote] = useState<JupiterQuote | null>(null);
  const [swapQuoteLoading, setSwapQuoteLoading] = useState(false);

  const reset = useCallback(() => {
    resetAcrossQuote();
    setJupiterQuote(null);
  }, [resetAcrossQuote]);

  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({
    hash: typeof txHash === "string" && txHash.startsWith("0x") ? (txHash as `0x${string}`) : undefined,
  });

  // The bridge itself routes through Across's own contracts, not
  // PlatformFeeRouterV2 — but bridge activity still nudges the same rolling
  // counter as swaps, since Robinhood Chain (origin or destination, always
  // involved either way) is the only chain that router is deployed on.
  useEffect(() => {
    if (isConfirmed || solanaTxSig) {
      const robinhood = getChainConfigByChainId(ROBINHOOD_CHAIN_ID);
      if (robinhood) maybeClaimSwapBridgeFees(robinhood);
    }
  }, [isConfirmed, txHash, solanaTxSig]);

  // Solana can only be an origin (direction "in"). It lands on a regular EVM
  // chain (the "externalChainId" picker, reused as a landing-chain picker in
  // this mode) rather than straight into Robinhood Chain — Across's API
  // currently refuses to execute a destination-side swap on any route that
  // involves Solana ("Destination swaps are not supported yet for routes
  // involving Solana"), and every inbound bridge needs exactly that kind of
  // swap since it always lands as ETH on Robinhood Chain (the gas token
  // there), never the stablecoin actually sent. Landing on an EVM chain with
  // real USDC (no swap needed there) sidesteps that restriction; a second,
  // ordinary bridge step (already fully supported for EVM<->EVM routes)
  // then swaps + bridges that USDC on into Robinhood Chain as ETH. Outbound
  // Solana-as-destination isn't wired up either way — would need a
  // Solana-format appFeeRecipient.
  useEffect(() => {
    if (useSolanaOrigin) setDirection("in");
  }, [useSolanaOrigin]);

  useEffect(() => {
    getChains()
      .then((list) => {
        setAllChains(list);
        const evmOptions = list.filter(
          (c) => c.chainId !== ROBINHOOD_CHAIN_ID && SUPPORTED_EVM_CHAIN_IDS.has(c.chainId)
        );
        setChains(evmOptions);
        if (!externalChainId && evmOptions.length) {
          const preferred = evmOptions.find((c) => c.chainId === 42161) ?? evmOptions[0];
          setExternalChainId(preferred.chainId);
        }
      })
      .catch((e) => setErrorMsg(e.message));
  }, [getChains, externalChainId]);

  const originChainId = useSolanaOrigin ? SOLANA_CHAIN_ID : direction === "in" ? externalChainId : ROBINHOOD_CHAIN_ID;
  const destinationChainId = useSolanaOrigin ? externalChainId : direction === "in" ? ROBINHOOD_CHAIN_ID : externalChainId;

  // Human-readable labels for status messaging — resolved dynamically so the
  // confirmation copy is correct for Solana->EVM, external->Robinhood,
  // and Robinhood->external, instead of hardcoding "Robinhood Chain" everywhere.
  const externalChainName = chains.find((c) => c.chainId === externalChainId)?.name;
  const originLabel = useSolanaOrigin
    ? "Solana"
    : direction === "in"
    ? externalChainName ?? "the origin chain"
    : "Robinhood Chain";
  const destinationLabel = useSolanaOrigin
    ? externalChainName ?? "the landing chain"
    : direction === "in"
    ? "Robinhood Chain"
    : externalChainName ?? "the destination chain";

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

  const allowedSymbols = useSolanaOrigin ? SOLANA_SUPPORTED_SYMBOLS : SUPPORTED_SYMBOLS;

  const originTokens = useMemo(
    () => (originChainId ? (chainTokens[originChainId] ?? []).filter((t) => allowedSymbols.includes(t.symbol)) : []),
    [originChainId, chainTokens, allowedSymbols]
  );
  const destinationTokens = useMemo(
    () => (destinationChainId ? chainTokens[destinationChainId] ?? [] : []),
    [destinationChainId, chainTokens]
  );

  const inputToken = useMemo(() => originTokens.find((t) => t.symbol === symbol), [originTokens, symbol]);

  // Across's SVM SpokePool can't bridge native SOL directly — a SOL-origin
  // deposit first swaps to USDC via Jupiter (see handleGetQuote/handleBridge),
  // so every Across-facing computation (output token, quote, deposit) below
  // is keyed off USDC rather than SOL whenever this is true.
  const needsSolanaSwap = useSolanaOrigin && inputToken?.symbol === "SOL";
  const solanaUsdcToken = useMemo(
    () => (useSolanaOrigin ? originTokens.find((t) => t.symbol === "USDC") : undefined),
    [useSolanaOrigin, originTokens]
  );
  const bridgeToken = needsSolanaSwap ? solanaUsdcToken : inputToken;

  const outputToken = useMemo(() => {
    if (!bridgeToken) return undefined;
    let wantedSymbol = bridgeToken.symbol;
    // ETH is Robinhood Chain's gas token — every inbound bridge lands as ETH
    // there regardless of what asset was sent, rather than a stablecoin the
    // user would then have to swap for gas separately.
    if (destinationChainId === ROBINHOOD_CHAIN_ID) wantedSymbol = "ETH";
    if (bridgeToken.symbol === "USDG" && destinationChainId !== ROBINHOOD_CHAIN_ID) wantedSymbol = "USDC";
    return destinationTokens.find((t) => t.symbol === wantedSymbol);
  }, [bridgeToken, destinationTokens, destinationChainId]);

  // Where funds actually land — EVM address on the destination chain.
  // Defaults to the connected EVM wallet, but Solana users need to type one in explicitly
  // since connecting Phantom's Solana side doesn't give us an EVM address at all.
  const recipientAddress = recipientOverride || address || "";

  // --- Balance fetching for the selected origin token ---------------------
  // EVM side: query the origin chain's own public RPC directly via viem,
  // rather than depending on wagmi's global config having every external
  // chain registered just to check a balance.
  useEffect(() => {
    if (useSolanaOrigin) return; // handled by the Solana effect below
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
  }, [useSolanaOrigin, address, originChainId, inputToken, allChains]);

  // Solana side: native SOL via connection.getBalance, SPL tokens via the
  // associated token account. Missing ATA (never received the token) = 0, not an error.
  useEffect(() => {
    if (!useSolanaOrigin || !solanaPublicKey || !inputToken) {
      if (useSolanaOrigin) setBalanceRaw(null);
      return;
    }

    let cancelled = false;
    setBalanceLoading(true);

    async function run() {
      try {
        if (inputToken!.symbol === "SOL") {
          const lamports = await connection.getBalance(solanaPublicKey!);
          if (!cancelled) setBalanceRaw(BigInt(lamports));
          return;
        }
        const mint = new PublicKey(inputToken!.address);
        const ata = getAssociatedTokenAddressSync(mint, solanaPublicKey!);
        try {
          const info = await connection.getTokenAccountBalance(ata);
          if (!cancelled) setBalanceRaw(BigInt(info.value.amount));
        } catch {
          if (!cancelled) setBalanceRaw(0n); // no ATA yet = zero balance, not an error
        }
      } catch {
        if (!cancelled) setBalanceRaw(null);
      } finally {
        if (!cancelled) setBalanceLoading(false);
      }
    }

    run();
    return () => {
      cancelled = true;
    };
  }, [useSolanaOrigin, solanaPublicKey, inputToken, connection]);

  const balanceFormatted = useMemo(() => {
    if (balanceRaw == null || !inputToken) return null;
    return formatUnits(balanceRaw, inputToken.decimals);
  }, [balanceRaw, inputToken]);

  function handleMax() {
    if (balanceRaw == null || !inputToken) return;
    const isNative = useSolanaOrigin
      ? inputToken.symbol === "SOL"
      : inputToken.address.toLowerCase() === ZERO_ADDRESS;
    const buffer = isNative ? (useSolanaOrigin ? SOLANA_NATIVE_RENT_BUFFER : EVM_NATIVE_GAS_BUFFER) : 0n;
    const usable = balanceRaw > buffer ? balanceRaw - buffer : 0n;
    setAmount(formatUnits(usable, inputToken.decimals));
    reset();
  }

  function toggleDirection() {
    setDirection((d) => (d === "in" ? "out" : "in"));
    setUseSolanaOrigin(false);
    setSymbol("ETH");
    reset();
    setTxHash(undefined);
    setSolanaTxSig(undefined);
  }

  function toggleSolanaOrigin() {
    setUseSolanaOrigin((v) => !v);
    setSymbol(useSolanaOrigin ? "ETH" : "USDC");
    reset();
    setTxHash(undefined);
    setSolanaTxSig(undefined);
  }

  // Sets up the second hop after a Solana->EVM deposit lands: bridging the
  // USDC that just arrived (on whatever chain externalChainId points at) on
  // into Robinhood Chain as ETH, via the ordinary already-working EVM path.
  function continueToRobinhood() {
    setUseSolanaOrigin(false);
    setDirection("in");
    setSymbol("USDC");
    setAmount("");
    reset();
    setTxHash(undefined);
    setSolanaTxSig(undefined);
  }

  // Resolves what actually gets quoted/bridged with Across. Ordinarily that's
  // just the selected origin token — but a SOL-origin bridge needs a SOL ->
  // USDC swap quote from Jupiter first, and the *guaranteed minimum* USDC out
  // (not the headline estimate) is what gets passed to Across, since that's
  // the worst-case amount actually available once the swap lands on-chain.
  async function resolveBridgeLeg(): Promise<{ bridgeToken: BridgeToken; amount: string; jupiterQuote: JupiterQuote | null }> {
    const rawAmount = toSmallestUnit(amount, inputToken!.decimals);
    if (!needsSolanaSwap) {
      return { bridgeToken: inputToken!, amount: rawAmount, jupiterQuote: null };
    }
    setSwapQuoteLoading(true);
    try {
      const jq = await getJupiterQuote({
        inputMint: WSOL_MINT,
        outputMint: solanaUsdcToken!.address,
        amount: rawAmount,
        slippageBps: JUPITER_SLIPPAGE_BPS,
      });
      return { bridgeToken: solanaUsdcToken!, amount: jq.otherAmountThreshold, jupiterQuote: jq };
    } finally {
      setSwapQuoteLoading(false);
    }
  }

  async function handleGetQuote() {
    setErrorMsg(null);
    reset();

    if (useSolanaOrigin && !solanaConnected) {
      setSolanaModalVisible(true);
      return;
    }
    if (!useSolanaOrigin && !address) {
      setErrorMsg("Connect your wallet first.");
      return;
    }
    if (!recipientAddress) {
      setErrorMsg("Enter a destination EVM address.");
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
    if (needsSolanaSwap && !solanaUsdcToken) {
      setErrorMsg("USDC isn't available on Solana right now — can't route SOL.");
      return;
    }
    if (!outputToken) {
      setErrorMsg(`${(bridgeToken ?? inputToken).symbol} can't be routed to ${destinationLabel} right now — try a different asset.`);
      return;
    }

    try {
      await getFreshQuote();
    } catch (e: any) {
      setErrorMsg(e.message ?? "Failed to fetch quote");
    }
  }

  // Across's quotes bake short-lived deadline parameters directly into the
  // returned calldata — if too much time passes between fetching a quote and
  // it actually landing on-chain (reviewing the screen, wallet-confirmation
  // delay, an approval tx that needs to be mined first...), the deposit
  // reverts with InvalidQuoteTimestamp(). Re-fetches a guaranteed-fresh quote
  // using the same params rather than trusting however old the current one is.
  // Also refreshes the Jupiter leg (when applicable) so the two stay in sync —
  // Jupiter's own quoted price drifts on the same kind of timescale.
  async function getFreshQuote() {
    const { bridgeToken: leg, amount: legAmount, jupiterQuote: jq } = await resolveBridgeLeg();
    setJupiterQuote(jq);
    const depositorAddress = useSolanaOrigin ? solanaPublicKey?.toBase58() ?? "" : address ?? "";
    const across = await fetchQuote({
      originChainId: originChainId!,
      destinationChainId: destinationChainId!,
      inputToken: leg.address,
      outputToken: outputToken!.address,
      amount: legAmount,
      depositor: depositorAddress,
      recipient: recipientAddress,
    });
    setQuoteFetchedAt(Date.now());
    return { across, jupiter: jq };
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
      let activeJupiterQuote = jupiterQuote;
      let activeFetchedAt = quoteFetchedAt;
      if (isQuoteStale(activeQuote, activeFetchedAt)) {
        const fresh = await getFreshQuote();
        activeQuote = fresh.across;
        activeJupiterQuote = fresh.jupiter;
        activeFetchedAt = Date.now();
      }

      if (useSolanaOrigin) {
        let bridgeInputAddress = inputToken.address;
        let bridgeInputAmount = toSmallestUnit(amount, inputToken.decimals);
        let swapLeg;

        if (needsSolanaSwap) {
          if (!activeJupiterQuote) throw new Error("Missing swap quote — get a new quote and try again.");
          swapLeg = await getJupiterSwapInstructions({
            quoteResponse: activeJupiterQuote,
            userPublicKey: solanaPublicKey!.toBase58(),
          });
          bridgeInputAddress = solanaUsdcToken!.address;
          bridgeInputAmount = activeJupiterQuote.otherAmountThreshold;
        }

        const sig = await depositFromSolana({
          inputToken: bridgeInputAddress,
          outputToken: outputToken!.address,
          inputAmount: bridgeInputAmount,
          outputAmount: finalStepAmounts(activeQuote).outputAmount ?? "0",
          destinationChainId: ROBINHOOD_CHAIN_ID,
          recipientEvmAddress: recipientAddress,
          swapLeg,
        });
        setSolanaTxSig(sig);
        return;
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
        activeQuote = (await getFreshQuote()).across;
        activeFetchedAt = Date.now();
      }

      const hash = await sendTransactionAsync({
        to: activeQuote.swapTx.to as `0x${string}`,
        data: activeQuote.swapTx.data as `0x${string}`,
        value: activeQuote.swapTx.value ? BigInt(activeQuote.swapTx.value) : 0n,
      });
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
          {useSolanaOrigin
            ? `Bridge from Solana to ${externalChainName ?? "EVM"}`
            : direction === "in"
            ? "Bridge to Robinhood Chain"
            : "Bridge from Robinhood Chain"}
        </h2>
        {!useSolanaOrigin && (
          <button
            onClick={toggleDirection}
            className="text-sm px-2 py-1 rounded-lg border border-line text-muted hover:text-green hover:border-green transition-colors"
            title="Reverse direction"
          >
            <ArrowLeftRight size={15} />
          </button>
        )}
      </div>

      <button
        onClick={toggleSolanaOrigin}
        className={`w-full text-sm px-3 py-2 rounded-lg border transition-colors ${
          useSolanaOrigin ? "border-green text-green" : "border-line text-muted hover:border-green/50"
        }`}
      >
        {useSolanaOrigin ? "◎ Bridging from Solana — switch to EVM chains" : "◎ Bridge from Solana instead"}
      </button>

      <div className="space-y-2">
        <label className="text-sm text-muted">
          {useSolanaOrigin ? "Land on" : direction === "in" ? "From" : "To"}
        </label>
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

      {useSolanaOrigin && (
        <>
          <div className="rounded-lg bg-bg/60 border border-line p-3 text-sm flex items-center justify-between gap-3">
            {solanaConnected ? (
              <>
                <span className="text-green-lite">Solana wallet connected: {solanaPublicKey?.toBase58().slice(0, 6)}…</span>
                <button onClick={() => disconnectSolana()} className="text-muted hover:text-red-400 transition-colors shrink-0">
                  Disconnect
                </button>
              </>
            ) : (
              <button onClick={() => setSolanaModalVisible(true)} className="text-green hover:underline">
                Connect Phantom / Solflare
              </button>
            )}
          </div>
          <p className="text-xs text-muted/70">
            Across doesn't support bridging straight from Solana into Robinhood Chain yet — this lands as USDC
            on {externalChainName ?? "the selected chain"} first. Bridge that USDC into Robinhood Chain as a
            quick second step.
          </p>
        </>
      )}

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

      {useSolanaOrigin && (
        <div className="space-y-2">
          <label className="text-sm text-muted">Destination EVM address ({destinationLabel})</label>
          <input
            type="text"
            value={recipientOverride}
            onChange={(e) => setRecipientOverride(e.target.value)}
            placeholder={address ?? "0x..."}
            className="w-full rounded-lg bg-bg/60 border border-line p-2 font-mono text-sm text-cream outline-none focus:border-green"
          />
          <p className="text-xs text-muted/70">
            Solana wallets don't hold an EVM address — tell us where on {destinationLabel} your funds should land.
          </p>
        </div>
      )}

      {!quote && (
        <Button variant="green" onClick={handleGetQuote} disabled={loading || swapQuoteLoading || !amount}>
          {loading || swapQuoteLoading ? "Fetching quote…" : "Get quote"}
        </Button>
      )}

      {quote && (
        <div className="rounded-lg bg-bg/60 border border-line p-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-muted">You send</span>
            <span className="font-mono text-cream">{amount} {symbol}</span>
          </div>
          {needsSolanaSwap && (
            <div className="flex justify-between">
              <span className="text-muted">Route</span>
              <span className="text-cream">SOL → USDC → {destinationLabel}</span>
            </div>
          )}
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

      {quote && !txHash && !solanaTxSig && (
        <Button variant="green" onClick={handleBridge} disabled={loading}>
          Confirm bridge
        </Button>
      )}

      {(txHash || solanaTxSig) && (
        <div className="text-sm space-y-2">
          {txHash && isConfirming && <p className="text-muted">Confirming on {originLabel}…</p>}
          {(isConfirmed || solanaTxSig) && (
            <p className="text-green-lite">
              Bridge submitted. Funds should arrive on {destinationLabel} shortly.
            </p>
          )}
          {solanaTxSig && (
            <>
              <p className="text-muted">
                Once that USDC lands on {destinationLabel}, bridge it into Robinhood Chain as a second step.
              </p>
              <Button variant="green" onClick={continueToRobinhood}>
                Continue to Robinhood Chain
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
