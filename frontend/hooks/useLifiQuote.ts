"use client";

import { useCallback, useState } from "react";
import { getQuote, getRoutes, convertQuoteToRoute, executeRoute, resumeRoute } from "@lifi/sdk";
import type { LiFiStep, ExtendedChain, Route } from "@lifi/types";
import type { RouteExtended } from "@lifi/sdk";
import { lifi } from "@/lib/lifi";
import { savePendingRoute, clearPendingRoute, isRouteDone } from "@/lib/lifiRoutePersistence";

// getQuote (the single-quote endpoint) has no way to pass allowSwitchChain,
// so any route requiring a signature on the destination chain — e.g.
// Mayan's Sui bridges (mayanMCTP/mayanFastMCTP) — gets silently excluded
// server-side and getQuote comes back "No available quotes" even though a
// real route exists. Confirmed live against LI.FI's API: the exact same
// Sui->Ethereum/Solana transfer that 404s via /quote returns real routes
// via /advanced/routes with allowSwitchChain:true. Only the broader routes
// search supports that option, so this is a genuine fallback, not a retry.
function routeToDisplayStep(route: Route): LiFiStep {
  const first = route.steps[0];
  const totalDuration = route.steps.reduce((sum, s) => sum + (s.estimate?.executionDuration ?? 0), 0);
  const multiStep = route.steps.length > 1;
  return {
    ...first,
    tool: multiStep ? "multi-step" : first.tool,
    toolDetails: multiStep
      ? { key: "multi-step", name: route.steps.map((s) => s.toolDetails?.name ?? s.tool).join(" → "), logoURI: first.toolDetails.logoURI }
      : first.toolDetails,
    estimate: {
      ...first.estimate,
      fromAmountUSD: route.fromAmountUSD,
      toAmount: route.toAmount,
      toAmountMin: route.toAmountMin,
      toAmountUSD: route.toAmountUSD,
      executionDuration: totalDuration || first.estimate.executionDuration,
    },
  };
}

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
  // Only set when `quote` came from the getRoutes fallback below — the real
  // (possibly multi-step) Route it was derived from, already Route-shaped
  // and directly executable, unlike a single quote step which still needs
  // convertQuoteToRoute's single-step wrapping.
  const [quoteRoute, setQuoteRoute] = useState<Route | null>(null);
  const [route, setRoute] = useState<RouteExtended | null>(null);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getSupportedChains = useCallback(async (): Promise<ExtendedChain[]> => {
    return lifi.getChains();
  }, []);

  const fetchQuote = useCallback(async (p: LifiQuoteParams) => {
    setLoading(true);
    setError(null);
    setQuoteRoute(null);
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
      try {
        const { routes } = await getRoutes(lifi, {
          fromChainId: p.fromChainId,
          fromAmount: p.fromAmount,
          fromTokenAddress: p.fromTokenAddress,
          fromAddress: p.fromAddress,
          toChainId: p.toChainId,
          toTokenAddress: p.toTokenAddress,
          toAddress: p.toAddress,
          options: { slippage: p.slippage, allowSwitchChain: true },
        });
        const best = routes[0];
        if (!best) throw e;
        const displayStep = routeToDisplayStep(best);
        setQuote(displayStep);
        setQuoteRoute(best);
        return displayStep;
      } catch {
        const msg = e?.message ?? "Failed to fetch cross-chain quote";
        setError(msg);
        setQuote(null);
        throw e;
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Shared between a fresh execution and a resumed one — on every update,
  // both track the live route AND persist it, so the swap survives a reload;
  // once every step reports DONE, the persisted copy is cleared since
  // there's nothing left to resume.
  const handleRouteUpdate = useCallback((r: RouteExtended, onUpdate?: (r: RouteExtended) => void) => {
    setRoute(r);
    if (isRouteDone(r)) {
      clearPendingRoute();
    } else {
      savePendingRoute(r);
    }
    onUpdate?.(r);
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
      // quoteRoute (already Route-shaped, possibly multiple real steps) is
      // only set alongside `quote` by the getRoutes fallback in fetchQuote —
      // convertQuoteToRoute would collapse it back down to a single step
      // (the display-only pseudo-step), silently dropping any second leg.
      const initialRoute = quoteRoute ?? convertQuoteToRoute(step);
      const result = await executeRoute(lifi, initialRoute, {
        updateRouteHook: (r) => handleRouteUpdate(r, onUpdate),
      });
      setRoute(result);
      clearPendingRoute();
      return result;
    } catch (e: any) {
      const msg = e?.message ?? "Cross-chain swap failed";
      setError(msg);
      throw e;
    } finally {
      setExecuting(false);
    }
  }, [handleRouteUpdate, quoteRoute]);

  // Picks a route back up after an interrupted execution (tab closed/reloaded
  // mid-swap) — given the persisted route object itself (see
  // lib/lifiRoutePersistence.ts), not just an id, since LI.FI's own in-memory
  // active-route tracking doesn't survive a reload either.
  const resumeQuote = useCallback(async (persistedRoute: RouteExtended, onUpdate?: (r: RouteExtended) => void) => {
    setExecuting(true);
    setError(null);
    try {
      const result = await resumeRoute(lifi, persistedRoute, {
        updateRouteHook: (r) => handleRouteUpdate(r, onUpdate),
      });
      setRoute(result);
      clearPendingRoute();
      return result;
    } catch (e: any) {
      const msg = e?.message ?? "Failed to resume cross-chain swap";
      setError(msg);
      throw e;
    } finally {
      setExecuting(false);
    }
  }, [handleRouteUpdate]);

  const reset = useCallback(() => {
    setQuote(null);
    setQuoteRoute(null);
    setRoute(null);
    setError(null);
  }, []);

  return {
    quote,
    route,
    // Route.containsSwitchChain is LI.FI's own flag for exactly this case —
    // a bridge (e.g. Mayan, only reachable via the getRoutes fallback above)
    // that needs a separate signature on the destination chain, not just
    // the source. Only meaningful for the fallback path: a plain getQuote
    // result never carries a Route object at all.
    requiresChainSwitch: quoteRoute?.containsSwitchChain ?? false,
    loading,
    executing,
    error,
    getSupportedChains,
    fetchQuote,
    executeQuote,
    resumeQuote,
    reset,
  };
}
