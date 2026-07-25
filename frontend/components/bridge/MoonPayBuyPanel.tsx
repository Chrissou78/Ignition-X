"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount } from "wagmi";
import { MoonPayProvider, MoonPayBuyWidget } from "@moonpay/moonpay-react";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { SUPPORTED_EVM_CHAIN_IDS } from "@/components/bridge/BridgePanel";

// Display names for the chains we're willing to offer here — kept in sync
// with BridgePanel's SUPPORTED_EVM_CHAIN_IDS, since "buy with card" only
// makes sense for a chain the existing crypto bridge can then move funds
// on from.
const CHAIN_NAMES: Record<number, string> = {
  1: "Ethereum",
  42161: "Arbitrum",
  8453: "Base",
  10: "Optimism",
  137: "Polygon",
  56: "BNB Chain",
  43114: "Avalanche",
  59144: "Linea",
};

// The handful of assets we offer per chain — kept small and stable rather
// than surfacing every long-tail token MoonPay lists for a network.
const WANTED_SYMBOLS = new Set(["eth", "weth", "usdc", "matic", "bnb", "avax"]);

type MoonPayCurrency = {
  code: string;
  name: string;
  type: "fiat" | "crypto";
  isSuspended?: boolean;
  metadata?: { chainId?: string | number; networkCode?: string };
};

type ChainAsset = { code: string; label: string };

export function MoonPayBuyPanel({ onContinueToBridge }: { onContinueToBridge: (chainId: number) => void }) {
  const { address } = useAccount();
  const apiKey = process.env.NEXT_PUBLIC_MOONPAY_API_KEY;

  const [assetsByChain, setAssetsByChain] = useState<Record<number, ChainAsset[]>>({});
  const [loadingCurrencies, setLoadingCurrencies] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [chainId, setChainId] = useState<number | null>(null);
  const [currencyCode, setCurrencyCode] = useState<string>("");
  const [fiatAmount, setFiatAmount] = useState("100");
  const [widgetOpen, setWidgetOpen] = useState(false);
  const [purchaseStarted, setPurchaseStarted] = useState(false);
  const [completedFeeUsd, setCompletedFeeUsd] = useState<number | null>(null);

  // Display-only estimate — the fee itself is configured on MoonPay's
  // dashboard (On-ramp > Fees), not via any widget/API parameter. This just
  // mirrors that number in the UI so it's not a surprise at checkout;
  // onTransactionCompleted below reports back what was actually charged.
  const partnerFeePercent = process.env.NEXT_PUBLIC_MOONPAY_PARTNER_FEE_PERCENT;

  // MoonPay's currency list is public and account-agnostic (no apiKey
  // needed) — querying it live, rather than hardcoding currencyCode
  // strings, is the only reliable way to know which of our chains it
  // actually supports and under what code (e.g. "eth_arbitrum" vs "eth_arb").
  useEffect(() => {
    let cancelled = false;
    fetch("https://api.moonpay.com/v3/currencies?show=enabled")
      .then((res) => {
        if (!res.ok) throw new Error(`MoonPay currencies request failed (${res.status})`);
        return res.json();
      })
      .then((list: MoonPayCurrency[]) => {
        if (cancelled) return;
        const grouped: Record<number, ChainAsset[]> = {};
        for (const c of list) {
          if (c.type !== "crypto" || c.isSuspended) continue;
          const rawChainId = c.metadata?.chainId;
          const cid = typeof rawChainId === "string" ? Number(rawChainId) : rawChainId;
          if (!cid || !SUPPORTED_EVM_CHAIN_IDS.has(cid)) continue;
          const symbol = c.code.split("_")[0];
          if (!WANTED_SYMBOLS.has(symbol)) continue;
          (grouped[cid] ??= []).push({ code: c.code, label: c.name || c.code.toUpperCase() });
        }
        setAssetsByChain(grouped);
        const firstChain = Number(Object.keys(grouped)[0]);
        if (firstChain) {
          setChainId(firstChain);
          setCurrencyCode(grouped[firstChain][0]?.code ?? "");
        }
      })
      .catch((e) => setFetchError(e.message))
      .finally(() => setLoadingCurrencies(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const availableChainIds = useMemo(
    () => Object.keys(assetsByChain).map(Number).sort((a, b) => a - b),
    [assetsByChain]
  );
  const assetsForChain = chainId ? assetsByChain[chainId] ?? [] : [];

  function handleChainChange(nextChainId: number) {
    setChainId(nextChainId);
    setCurrencyCode(assetsByChain[nextChainId]?.[0]?.code ?? "");
    setWidgetOpen(false);
  }

  if (!apiKey) {
    return (
      <div className="max-w-md mx-auto rounded-panel border border-line bg-grad-panel p-6 text-sm text-muted">
        Buy-with-card isn't configured yet — set <code className="text-cream">NEXT_PUBLIC_MOONPAY_API_KEY</code> and{" "}
        <code className="text-cream">MOONPAY_SECRET_KEY</code> to enable it.
      </div>
    );
  }

  if (!address) {
    return (
      <div className="max-w-md mx-auto rounded-panel border border-line bg-grad-panel p-6 text-center space-y-3">
        <ConnectWalletButton size="lg" full />
        <p className="text-sm text-muted">Connect a wallet to buy crypto with a card.</p>
      </div>
    );
  }

  return (
    <MoonPayProvider apiKey={apiKey} debug={process.env.NODE_ENV !== "production"}>
      <div className="max-w-md mx-auto rounded-panel border border-line bg-grad-panel p-6 space-y-4">
        <h2 className="font-display font-bold uppercase tracking-wide text-lg">Buy crypto with a card</h2>

        {loadingCurrencies && <p className="text-sm text-muted">Loading available assets…</p>}
        {fetchError && <p className="text-sm text-red-400">Couldn't reach MoonPay: {fetchError}</p>}

        {!loadingCurrencies && !fetchError && availableChainIds.length === 0 && (
          <p className="text-sm text-muted">No MoonPay-supported assets match this bridge's chains right now.</p>
        )}

        {chainId && (
          <>
            <div className="space-y-2">
              <label className="text-sm text-muted">Deliver to</label>
              <select
                className="w-full rounded-lg bg-bg/60 border border-line p-2 text-cream outline-none focus:border-green [&>option]:bg-panel [&>option]:text-cream"
                value={chainId}
                onChange={(e) => handleChainChange(Number(e.target.value))}
              >
                {availableChainIds.map((cid) => (
                  <option key={cid} value={cid} className="bg-panel text-cream">
                    {CHAIN_NAMES[cid] ?? `Chain ${cid}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-sm text-muted">Asset</label>
              <div className="flex gap-2 flex-wrap">
                {assetsForChain.map((a) => (
                  <button
                    key={a.code}
                    onClick={() => {
                      setCurrencyCode(a.code);
                      setWidgetOpen(false);
                    }}
                    className={`px-3 py-1 rounded-lg text-sm border transition-colors ${
                      currencyCode === a.code ? "border-green text-green" : "border-line text-muted hover:border-green/50"
                    }`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm text-muted">Amount (USD)</label>
              <input
                type="number"
                min="0"
                value={fiatAmount}
                onChange={(e) => {
                  setFiatAmount(e.target.value);
                  setWidgetOpen(false);
                }}
                placeholder="100"
                className="w-full rounded-lg bg-bg/60 border border-line p-2 text-cream font-mono outline-none focus:border-green"
              />
            </div>

            {partnerFeePercent && (
              <p className="text-xs text-muted">Platform fee ({partnerFeePercent}%): included in MoonPay's quoted price.</p>
            )}

            <Button
              variant="green"
              onClick={() => {
                setWidgetOpen(true);
                setPurchaseStarted(true);
                setCompletedFeeUsd(null);
              }}
              disabled={!currencyCode || !fiatAmount || Number(fiatAmount) <= 0}
            >
              Continue to MoonPay
            </Button>

            {/* newTab keeps this outside any iframe — Apple Pay refuses to
                render inside one, and it sidesteps needing to size/host an
                embedded checkout ourselves. */}
            {widgetOpen && (
              <MoonPayBuyWidget
                variant="newTab"
                baseCurrencyCode="usd"
                baseCurrencyAmount={fiatAmount}
                defaultCurrencyCode={currencyCode}
                walletAddress={address}
                visible
                onUrlSignatureRequested={async (url: string) => {
                  const res = await fetch("/api/moonpay-sign", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ url }),
                  });
                  const { signature } = await res.json();
                  return signature;
                }}
                onTransactionCompleted={async (props) => {
                  setCompletedFeeUsd(props.extraFeeAmount);
                }}
              />
            )}

            {purchaseStarted && (
              <div className="rounded-lg bg-bg/60 border border-line p-3 text-sm space-y-2">
                <p className="text-muted">
                  Finish your purchase in the MoonPay tab — funds land directly in your wallet on{" "}
                  {CHAIN_NAMES[chainId] ?? "the chosen chain"}. Once they arrive, bridge them to Robinhood Chain:
                </p>
                {completedFeeUsd !== null && (
                  <p className="text-green-lite">
                    Purchase completed — platform fee charged: ${completedFeeUsd.toFixed(2)}.
                  </p>
                )}
                <Button variant="ghost" size="sm" onClick={() => onContinueToBridge(chainId)}>
                  Continue to bridge
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </MoonPayProvider>
  );
}
