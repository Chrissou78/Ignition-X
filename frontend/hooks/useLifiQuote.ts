"use client";

import { useCallback, useState } from "react";
import {
  getQuote,
  getTokens,
  convertQuoteToRoute,
  executeRoute,
  getStatus,
} from "@lifi/sdk";
import type { LiFiStep, ExtendedChain, Token, StatusResponse } from "@lifi/types";
import type { RouteExtended } from "@lifi/sdk";
import { lifi } from "@/lib/lifi";

export interface LifiQuoteParams {
  fromChainId: number;
  fromTokenAddress: string;
  fromAddress: string;
  fromAmount: string; // smallest unit (wei/lamports)
  toChainId: number;
  toTokenAddress: string;
  toAddress?: string; // defaults to fromAddress server-side
  slippage?: number; // 0.03 = 3%
}

export function useLifiQuote() {
  const [quote, setQuote] = useState<LiFiStep | null>(null);
  const [route, setRoute] = useState<RouteExtended | null>(null);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getSupportedChains = useCallback(async (): Promise<ExtendedChain[]> => {
    return lifi.getChains();
  }, []);

  const getChainTokens = useCallback(async (chainId: number): Promise<Token[]> => {
    const res = await getTokens(lifi, { chains: [chainId] });
    return res.tokens[chainId] ?? [];
  }, []);

  const fetchQuote = useCallback(async (p: LifiQuoteParams) => {
    setLoading(true);
    setError(null);
    try {
      const step = await getQuote(lifi, {
        fromChain: p.fromChainId,
        fromToken: p.fromTokenAddress,
        fromAddress: p.fromAddress,
        fromAmount: p.fromAmount,
        toChain: p.toChainId,
        toToken: p.toTokenAddress,
        toAddress: p.toAddress,
        slippage: p.slippage,
      });
      setQuote(step);
      return step;
    } catch (e: any) {
      const msg = e?.message ?? "Failed to fetch cross-chain quote";
      setError(msg);
      setQuote(null);
      throw e;
    } finally {
      setLoading(false);
    }
  }, []);

  // executeRoute drives the ENTIRE cross-chain flow itself — approvals,
  // source-chain tx, chain switching, and (for EVM<->EVM) waiting for the
  // destination-chain leg to land — via whichever SDKProvider (EthereumProvider
  // /SolanaProvider, wired in lib/lifi.ts) matches the step's chain type.
  // onUpdate fires on every step-status change so the caller can render live
  // progress (wallet confirmation -> pending -> done) instead of one long spinner.
  const executeQuote = useCallback(async (step: LiFiStep, onUpdate?: (r: RouteExtended) => void) => {
    setExecuting(true);
    setError(null);
    try {
      const initialRoute = convertQuoteToRoute(step);
      const result = await executeRoute(lifi, initialRoute, {
        updateRouteHook: (r) => {
          setRoute(r);
          onUpdate?.(r);
        },
      });
      setRoute(result);
      return result;
    } catch (e: any) {
      const msg = e?.message ?? "Cross-chain swap failed";
      setError(msg);
      throw e;
    } finally {
      setExecuting(false);
    }
  }, []);

  // Best-effort direct status check (e.g. after a page reload mid-bridge,
  // where executeRoute's own in-memory tracking is gone) — bridging/substatus
  // fields only apply to the cross-chain leg, so bridge is required.
  const checkStatus = useCallback(
    async (params: { txHash: string; bridge: string; fromChain: number; toChain?: number }): Promise<StatusResponse | null> => {
      try {
        return await getStatus(lifi, params);
      } catch {
        return null;
      }
    },
    []
  );

  const reset = useCallback(() => {
    setQuote(null);
    setRoute(null);
    setError(null);
  }, []);

  return {
    quote,
    route,
    loading,
    executing,
    error,
    getSupportedChains,
    getChainTokens,
    fetchQuote,
    executeQuote,
    checkStatus,
    reset,
  };
}
