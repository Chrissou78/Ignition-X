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

// LI.FI doesn't expose a static "minimum amount" per token/chain — the real
// minimum is per-bridge-path and dynamic (gas costs, liquidity), and the
// numbers in a failed quote's error detail are sometimes denominated in an
// intermediate swap token rather than the actual "from" token (confirmed
// live: a 1-wei ETH quote's filteredOut reasons cited wildly different
// "Transferred amount" figures for the same input, one per bridge's own
// intermediate token). Rather than parse and display a number that could
// silently be wrong, this only detects the *shape* of an amount-too-low
// failure and surfaces a qualitative warning — see swap/page.tsx.
function looksLikeAmountTooLow(err: any): boolean {
  const httpErr = err?.cause?.responseBody ? err.cause : err?.responseBody ? err : null;
  const unavailable = httpErr?.responseBody?.errors;
  if (!unavailable) return false;
  const reasons: string[] = [
    ...(unavailable.filteredOut ?? []).map((r: any) => r?.reason ?? ""),
    ...(unavailable.failed ?? []).flatMap((f: any) => Object.values(f?.subpaths ?? {}).flat()).map((t: any) => t?.message ?? t?.code ?? ""),
  ];
  return reasons.some((r) => /acceptable range|fees? higher than|amount.*too low|negative resulting/i.test(r));
}

export function useLifiQuote() {
  const [quote, setQuote] = useState<LiFiStep | null>(null);
  const [amountTooLow, setAmountTooLow] = useState(false);
  // The sender address the CURRENT quote was actually fetched for — kept
  // separate from whatever wallet happens to be connected right now.
  // LI.FI's Solana execution path resolves its signer dynamically, by
  // wallet name, entirely independent of the address baked into the quote
  // — if the user switches which Solana wallet is connected between
  // fetching a quote and hitting Swap, the route still carries the OLD
  // wallet's address but would silently sign with the NEW wallet instead,
  // which is exactly the "wallet signing is not the same" bug this guards
  // against. The caller must compare this against the live connected
  // address before calling executeQuote — see swap/page.tsx's
  // handleCrossChainSwap.
  const [quoteFromAddress, setQuoteFromAddress] = useState<string | null>(null);
  // The DESTINATION address this quote was built for — i.e. where the
  // bridged funds will actually land. The mirror image of quoteFromAddress
  // above, and just as load-bearing: on a two-transaction route (bridge into
  // native ETH, then a local swap into a project token) the second
  // transaction is signed by whatever wallet is connected AT CLICK TIME,
  // which is not necessarily the wallet that received the bridged funds.
  // Without this, leg 2 would spend the newly-connected wallet's own ETH
  // while the bridged ETH sat untouched elsewhere. See lib/secondHopGuard.ts.
  const [quoteToAddress, setQuoteToAddress] = useState<string | null>(null);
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
    setAmountTooLow(false);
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
      setQuoteFromAddress(p.fromAddress);
      setQuoteToAddress(p.toAddress ?? p.fromAddress); // LI.FI defaults toAddress to fromAddress server-side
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
        setQuoteFromAddress(p.fromAddress);
        setQuoteToAddress(p.toAddress ?? p.fromAddress);
        return displayStep;
      } catch (routesErr: any) {
        const msg = e?.message ?? "Failed to fetch cross-chain quote";
        setError(msg);
        setQuote(null);
        setQuoteFromAddress(null);
        setQuoteToAddress(null);
        // getRoutes' error is the one more likely to carry the full
        // unavailableRoutes detail (that's the /routes endpoint's actual
        // response shape) — check both, since either could have it.
        setAmountTooLow(looksLikeAmountTooLow(routesErr) || looksLikeAmountTooLow(e));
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
  // expectedFromAddress is the LIVE currently-connected sender address, read
  // fresh by the caller right before calling this — compared against the
  // address the quote was actually fetched for (quoteFromAddress) so a
  // wallet switch during the auto-quote debounce window can never execute
  // a route signed by the wrong wallet (see quoteFromAddress's comment).
  const executeQuote = useCallback(async (step: LiFiStep, expectedFromAddress: string, onUpdate?: (r: RouteExtended) => void) => {
    if (quoteFromAddress && expectedFromAddress.toLowerCase() !== quoteFromAddress.toLowerCase()) {
      const msg = "Your connected wallet changed since this quote was fetched — refresh the quote before swapping.";
      setError(msg);
      throw new Error(msg);
    }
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
  }, [handleRouteUpdate, quoteRoute, quoteFromAddress]);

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
    setQuoteFromAddress(null);
    setRoute(null);
    setError(null);
    setAmountTooLow(false);
  }, []);

  return {
    quote,
    quoteFromAddress,
    quoteToAddress,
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
    // True when the last fetchQuote failure looked like "amount too small
    // for any available route" — see looksLikeAmountTooLow's comment for
    // why this is a qualitative flag, not a precise minimum figure.
    amountTooLow,
    getSupportedChains,
    fetchQuote,
    executeQuote,
    resumeQuote,
    reset,
  };
}
