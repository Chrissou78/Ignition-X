import { useState, useCallback } from "react";
import { parseUnits } from "viem";

const ACROSS_BASE_URL =
  process.env.NEXT_PUBLIC_ACROSS_ENV === "testnet"
    ? "https://testnet.across.to/api"
    : "https://app.across.to/api";

const ACROSS_INTEGRATOR_ID = process.env.NEXT_PUBLIC_ACROSS_INTEGRATOR_ID ?? ""; // e.g. "0xdead", assigned by Across team
const ACROSS_API_KEY = process.env.NEXT_PUBLIC_ACROSS_API_KEY ?? ""; // production only

const APP_FEE = "0.003"; // 0.3%
const APP_FEE_RECIPIENT = process.env.NEXT_PUBLIC_BRIDGE_FEE_RECIPIENT ?? ""; // your treasury address on the destination chain

// Across's own numeric stand-in for Solana mainnet (matches BridgePanel.tsx's
// SOLANA_CHAIN_ID — kept local here rather than shared since it's the only
// other place that needs it).
const SOLANA_CHAIN_ID = 34268394551451;

export interface BridgeToken {
  chainId: number;
  address: string;
  symbol: string;
  decimals: number;
  priceUsd?: string;
}

export interface BridgeChain {
  chainId: number;
  name: string;
  publicRpcUrl: string;
  explorerUrl: string;
}

export interface BridgeQuote {
  crossSwapType: string;
  checks: {
    allowance: { token: string; spender: string; actual: string; expected: string };
    balance: { token: string; actual: string; expected: string };
  };
  approvalTxns: { chainId: number; to: string; data: string }[];
  swapTx: {
    simulationSuccess: boolean;
    chainId: number;
    to: string;
    data: string;
    value: string;
    gas: string;
    maxFeePerGas?: string;
    maxPriorityFeePerGas?: string;
  };
  fees: { total: string; totalMax: string; originGas: string };
  expectedFillTime: number;
  quoteExpiryTimestamp: number;
}

interface FetchQuoteParams {
  originChainId: number;
  destinationChainId: number;
  inputToken: string;
  outputToken: string;
  amount: string; // smallest unit, already parsed
  depositor: string;
  recipient?: string; // defaults to depositor
}

async function acrossFetch(path: string, params?: URLSearchParams) {
  const url = params ? `${ACROSS_BASE_URL}${path}?${params}` : `${ACROSS_BASE_URL}${path}`;
  const headers: Record<string, string> = {};
  if (ACROSS_API_KEY) headers["Authorization"] = `Bearer ${ACROSS_API_KEY}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Across API ${res.status}: ${body || res.statusText}`);
  }
  return res.json();
}

export function useBridgeQuote() {
  const [quote, setQuote] = useState<BridgeQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getChains = useCallback(async (): Promise<BridgeChain[]> => {
    return acrossFetch("/swap/chains");
  }, []);

  const getTokens = useCallback(async (chainId: number): Promise<BridgeToken[]> => {
    const params = new URLSearchParams({ chainId: String(chainId) });
    return acrossFetch("/swap/tokens", params);
  }, []);

  const fetchQuote = useCallback(
    async (p: FetchQuoteParams) => {
      setLoading(true);
      setError(null);
      try {
        const involvesSolana = p.originChainId === SOLANA_CHAIN_ID || p.destinationChainId === SOLANA_CHAIN_ID;

        if (!involvesSolana && !APP_FEE_RECIPIENT) {
          throw new Error("Bridge fee recipient is not configured (NEXT_PUBLIC_BRIDGE_FEE_RECIPIENT)");
        }

        const params = new URLSearchParams({
          tradeType: "exactInput",
          originChainId: String(p.originChainId),
          destinationChainId: String(p.destinationChainId),
          inputToken: p.inputToken,
          outputToken: p.outputToken,
          amount: p.amount,
          depositor: p.depositor,
          recipient: p.recipient ?? p.depositor,
        });
        // Across rejects appFee/appFeeRecipient outright on any route touching
        // Solana ("App fee is not supported for routes involving Solana") —
        // our 0.3% cut just doesn't apply to those routes.
        if (!involvesSolana) {
          params.set("appFee", APP_FEE);
          params.set("appFeeRecipient", APP_FEE_RECIPIENT);
        }
        if (ACROSS_INTEGRATOR_ID) params.set("integratorId", ACROSS_INTEGRATOR_ID);

        const result: BridgeQuote = await acrossFetch("/swap/approval", params);

        if (!result.swapTx) {
          throw new Error("Quote failed: no swap transaction returned");
        }
        if (result.swapTx.simulationSuccess === false) {
          throw new Error("Quote simulation failed — route may be unavailable for this amount");
        }

        setQuote(result);
        return result;
      } catch (e: any) {
        const msg = e?.message ?? "Failed to fetch bridge quote";
        setError(msg);
        setQuote(null);
        throw e;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const toSmallestUnit = useCallback((amount: string, decimals: number) => {
    return parseUnits(amount || "0", decimals).toString();
  }, []);

  const reset = useCallback(() => {
    setQuote(null);
    setError(null);
  }, []);

  return { quote, loading, error, getChains, getTokens, fetchQuote, toSmallestUnit, reset };
}
