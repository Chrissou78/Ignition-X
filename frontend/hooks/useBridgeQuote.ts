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
  approvalTxns: { chainId: number; to: string; data: string }[] | null;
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

  // Origin-chain tx confirmation only proves the deposit was submitted —
  // the funds themselves land via a relayer filling on the destination
  // chain, tracked separately by Across's own indexer (~1-15s average
  // latency per their docs). "filled" is the only status that means the
  // recipient actually has the funds; anything else (e.g. "pending") means
  // keep waiting.
  const getDepositStatus = useCallback(
    async (originChainId: number, depositTxHash: string): Promise<{ status: string; fillTx?: string } | null> => {
      const params = new URLSearchParams({ originChainId: String(originChainId), depositTxHash });
      try {
        return await acrossFetch("/deposit/status", params);
      } catch {
        // Not indexed yet (or never will be, e.g. a non-bridge tx) — treat
        // as "still pending" rather than surfacing a scary error for what's
        // usually just a several-second indexing lag.
        return null;
      }
    },
    []
  );

  const fetchQuote = useCallback(
    async (p: FetchQuoteParams) => {
      setLoading(true);
      setError(null);
      try {
        if (!APP_FEE_RECIPIENT) {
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
          appFee: APP_FEE,
          appFeeRecipient: APP_FEE_RECIPIENT,
        });
        if (ACROSS_INTEGRATOR_ID) params.set("integratorId", ACROSS_INTEGRATOR_ID);

        const result: BridgeQuote = await acrossFetch("/swap/approval", params);

        if (!result.swapTx) {
          throw new Error("Quote failed: no swap transaction returned");
        }
        if (result.swapTx.simulationSuccess === false) {
          const balance = result.checks?.balance;
          const insufficientBalance = balance && BigInt(balance.actual) < BigInt(balance.expected);
          if (insufficientBalance) {
            throw new Error("Insufficient balance for this amount.");
          }

          // Across's simulation calls the real swap tx, which reverts if this
          // wallet hasn't already approved the input token — true for every
          // first-time bridge of a given token, since our own flow doesn't
          // submit approvalTxns until *after* accepting a quote. That's not
          // a routing problem, so only reject the quote when the failure
          // *isn't* explained by a plain missing allowance.
          const allowance = result.checks?.allowance;
          const onlyAllowanceIssue = allowance && BigInt(allowance.actual) < BigInt(allowance.expected);
          if (!onlyAllowanceIssue) {
            throw new Error("Quote simulation failed — route may be unavailable for this amount");
          }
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

  return { quote, loading, error, getChains, getTokens, fetchQuote, getDepositStatus, toSmallestUnit, reset };
}
