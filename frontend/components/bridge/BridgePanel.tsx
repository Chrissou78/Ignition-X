"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount, useSendTransaction, useWaitForTransactionReceipt, useSwitchChain } from "wagmi";
import { formatUnits } from "viem";
import { useWallet, useConnection } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useBridgeQuote, BridgeChain, BridgeToken } from "@/hooks/useBridgeQuote";
import { useSolanaDeposit } from "@/hooks/useSolanaDeposit";
import { Button } from "@/components/ui/Button";

const ROBINHOOD_CHAIN_ID = 4663;
const SOLANA_CHAIN_ID = 34268394551451;

// EVM chains only in the standard picker — Solana is offered as a distinct toggle,
// since it needs its own wallet connection and signing path entirely.
const SUPPORTED_EVM_CHAIN_IDS = new Set([
  1, 42161, 8453, 10, 137, 56, 43114, 59144, 143,
]);

const SUPPORTED_SYMBOLS = ["ETH", "WETH", "USDC", "USDG"];
const SOLANA_SUPPORTED_SYMBOLS = ["SOL", "USDC", "USDT"];

type Direction = "in" | "out"; // "in" = external -> Robinhood, "out" = Robinhood -> external

export function BridgePanel() {
  const { address, chainId: connectedChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();

  const { publicKey: solanaPublicKey, connected: solanaConnected } = useWallet();
  const { setVisible: setSolanaModalVisible } = useWalletModal();
  const { deposit: depositFromSolana } = useSolanaDeposit();

  const { quote, loading, error, getChains, getTokens, fetchQuote, toSmallestUnit, reset } =
    useBridgeQuote();

  const [direction, setDirection] = useState<Direction>("in");
  const [useSolanaOrigin, setUseSolanaOrigin] = useState(false);
  const [chains, setChains] = useState<BridgeChain[]>([]);
  const [externalChainId, setExternalChainId] = useState<number | null>(null);
  const [chainTokens, setChainTokens] = useState<Record<number, BridgeToken[]>>({});
  const [symbol, setSymbol] = useState("ETH");
  const [amount, setAmount] = useState("");
  const [recipientOverride, setRecipientOverride] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<`0x${string}` | string | undefined>();
  const [solanaTxSig, setSolanaTxSig] = useState<string | undefined>();

  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({
    hash: typeof txHash === "string" && txHash.startsWith("0x") ? (txHash as `0x${string}`) : undefined,
  });

  // Solana can only be an origin (direction "in"), landing on Robinhood Chain (EVM recipient).
  // Outbound Solana-as-destination isn't wired up yet — would need a Solana-format appFeeRecipient.
  useEffect(() => {
    if (useSolanaOrigin) setDirection("in");
  }, [useSolanaOrigin]);

  useEffect(() => {
    getChains()
      .then((list) => {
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
  const destinationChainId = useSolanaOrigin ? ROBINHOOD_CHAIN_ID : direction === "in" ? ROBINHOOD_CHAIN_ID : externalChainId;

  // Human-readable labels for status messaging — resolved dynamically so the
  // confirmation copy is correct for Solana->Robinhood, external->Robinhood,
  // and Robinhood->external, instead of hardcoding "Robinhood Chain" everywhere.
  const externalChainName = chains.find((c) => c.chainId === externalChainId)?.name;
  const originLabel = useSolanaOrigin
    ? "Solana"
    : direction === "in"
    ? externalChainName ?? "the origin chain"
    : "Robinhood Chain";
  const destinationLabel =
    useSolanaOrigin || direction === "in"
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

  const outputToken = useMemo(() => {
    if (!inputToken) return undefined;
    let wantedSymbol = inputToken.symbol;
    if (inputToken.symbol === "WETH" && destinationChainId === ROBINHOOD_CHAIN_ID) wantedSymbol = "ETH";
    if (inputToken.symbol === "USDC" && destinationChainId === ROBINHOOD_CHAIN_ID) wantedSymbol = "USDG";
    if (inputToken.symbol === "USDG" && destinationChainId !== ROBINHOOD_CHAIN_ID) wantedSymbol = "USDC";
    return destinationTokens.find((t) => t.symbol === wantedSymbol);
  }, [inputToken, destinationTokens, destinationChainId]);

  // Where funds actually land — EVM address on the destination chain.
  // Defaults to the connected EVM wallet, but Solana users need to type one in explicitly
  // since connecting Phantom's Solana side doesn't give us an EVM address at all.
  const recipientAddress = recipientOverride || address || "";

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
    if (!originChainId || !destinationChainId || !inputToken || !outputToken || !amount || Number(amount) <= 0) {
      setErrorMsg("Enter a valid amount.");
      return;
    }

    try {
      const smallestAmount = toSmallestUnit(amount, inputToken.decimals);
      const depositorAddress = useSolanaOrigin ? solanaPublicKey?.toBase58() ?? "" : address ?? "";

      await fetchQuote({
        originChainId,
        destinationChainId,
        inputToken: inputToken.address,
        outputToken: outputToken.address,
        amount: smallestAmount,
        depositor: depositorAddress,
        recipient: recipientAddress,
      });
    } catch (e: any) {
      setErrorMsg(e.message ?? "Failed to fetch quote");
    }
  }

  async function handleBridge() {
    if (!quote || !originChainId || !inputToken) return;
    setErrorMsg(null);

    try {
      if (useSolanaOrigin) {
        const sig = await depositFromSolana({
          inputToken: inputToken.address,
          outputToken: outputToken!.address,
          inputAmount: toSmallestUnit(amount, inputToken.decimals),
          outputAmount: (quote as any).outputAmount ?? "0",
          destinationChainId: ROBINHOOD_CHAIN_ID,
          recipientEvmAddress: recipientAddress,
        });
        setSolanaTxSig(sig);
        return;
      }

      if (connectedChainId !== originChainId) {
        await switchChainAsync({ chainId: originChainId });
      }

      for (const approvalTx of quote.approvalTxns ?? []) {
        await sendTransactionAsync({
          to: approvalTx.to as `0x${string}`,
          data: approvalTx.data as `0x${string}`,
        });
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }

      const hash = await sendTransactionAsync({
        to: quote.swapTx.to as `0x${string}`,
        data: quote.swapTx.data as `0x${string}`,
        value: quote.swapTx.value ? BigInt(quote.swapTx.value) : 0n,
      });
      setTxHash(hash);
    } catch (e: any) {
      setErrorMsg(e?.shortMessage ?? e?.message ?? "Bridge transaction failed");
    }
  }

  const outputPreview =
    quote && outputToken
      ? formatUnits(BigInt((quote as any).outputAmount ?? (quote as any).steps?.bridge?.outputAmount ?? "0"), outputToken.decimals)
      : null;

  return (
    <div className="max-w-md mx-auto rounded-2xl border border-white/10 bg-black/40 p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          {useSolanaOrigin
            ? "Bridge from Solana"
            : direction === "in"
            ? "Bridge to Robinhood Chain"
            : "Bridge from Robinhood Chain"}
        </h2>
        {!useSolanaOrigin && (
          <button
            onClick={toggleDirection}
            className="text-sm px-2 py-1 rounded-lg border border-white/10 text-white/60 hover:text-white"
            title="Reverse direction"
          >
            ⇄
          </button>
        )}
      </div>

      <button
        onClick={toggleSolanaOrigin}
        className={`w-full text-sm px-3 py-2 rounded-lg border ${
          useSolanaOrigin ? "border-gold text-gold" : "border-white/10 text-white/60"
        }`}
      >
        {useSolanaOrigin ? "◎ Bridging from Solana — switch to EVM chains" : "◎ Bridge from Solana instead"}
      </button>

      {!useSolanaOrigin && (
        <div className="space-y-2">
          <label className="text-sm text-white/60">{direction === "in" ? "From" : "To"}</label>
          <select
            className="w-full rounded-lg bg-white/5 border border-white/10 p-2 text-white [&>option]:bg-neutral-900 [&>option]:text-white"
            value={externalChainId ?? ""}
            onChange={(e) => {
              setExternalChainId(Number(e.target.value));
              reset();
            }}
          >
            {chains.map((c) => (
              <option key={c.chainId} value={c.chainId} className="bg-neutral-900 text-white">
                {c.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {useSolanaOrigin && (
        <div className="rounded-lg bg-white/5 border border-white/10 p-3 text-sm">
          {solanaConnected ? (
            <span className="text-green-400">Solana wallet connected: {solanaPublicKey?.toBase58().slice(0, 6)}…</span>
          ) : (
            <button onClick={() => setSolanaModalVisible(true)} className="text-gold hover:underline">
              Connect Phantom / Solflare
            </button>
          )}
        </div>
      )}

      <div className="space-y-2">
        <label className="text-sm text-white/60">Asset</label>
        <div className="flex gap-2 flex-wrap">
          {originTokens.map((t) => (
            <button
              key={t.symbol}
              onClick={() => {
                setSymbol(t.symbol);
                reset();
              }}
              className={`px-3 py-1 rounded-lg text-sm border ${
                symbol === t.symbol ? "border-gold text-gold" : "border-white/10 text-white/60"
              }`}
            >
              {t.symbol}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <label className="text-sm text-white/60">Amount</label>
        <input
          type="number"
          min="0"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            reset();
          }}
          placeholder="0.0"
          className="w-full rounded-lg bg-white/5 border border-white/10 p-2"
        />
      </div>

      {useSolanaOrigin && (
        <div className="space-y-2">
          <label className="text-sm text-white/60">Destination EVM address (Robinhood Chain)</label>
          <input
            type="text"
            value={recipientOverride}
            onChange={(e) => setRecipientOverride(e.target.value)}
            placeholder={address ?? "0x..."}
            className="w-full rounded-lg bg-white/5 border border-white/10 p-2 font-mono text-sm"
          />
          <p className="text-xs text-white/40">
            Solana wallets don't hold an EVM address — tell us where on Robinhood Chain your funds should land.
          </p>
        </div>
      )}

      {!quote && (
        <Button variant="gold" onClick={handleGetQuote} disabled={loading || !amount}>
          {loading ? "Fetching quote…" : "Get quote"}
        </Button>
      )}

      {quote && (
        <div className="rounded-lg bg-white/5 p-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-white/60">You send</span>
            <span>{amount} {symbol}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/60">Platform fee (0.3%)</span>
            <span>included in output</span>
          </div>
          <div className="flex justify-between">
            <span className="text-white/60">Estimated fill time</span>
            <span>~{(quote as any).expectedFillTime ?? (quote as any).estimatedFillTimeSec}s</span>
          </div>
          <div className="flex justify-between font-medium">
            <span className="text-white/60">You receive (min.)</span>
            <span>{outputPreview ?? "—"} {outputToken?.symbol}</span>
          </div>
        </div>
      )}

      {errorMsg && <p className="text-sm text-red-400">{errorMsg}</p>}
      {error && !errorMsg && <p className="text-sm text-red-400">{error}</p>}

      {quote && !txHash && !solanaTxSig && (
        <Button variant="gold" onClick={handleBridge} disabled={loading}>
          Confirm bridge
        </Button>
      )}

      {(txHash || solanaTxSig) && (
        <div className="text-sm space-y-1">
          {txHash && isConfirming && <p className="text-white/60">Confirming on {originLabel}…</p>}
          {(isConfirmed || solanaTxSig) && (
            <p className="text-green-400">
              Bridge submitted. Funds should arrive on {destinationLabel} shortly.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
