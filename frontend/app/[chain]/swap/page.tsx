"use client";

import { useState, useMemo, useEffect } from "react";
import { useParams } from "next/navigation";
import Script from "next/script";
import { useTelegramWebApp } from "@/lib/telegram";
import { ArrowUpDown } from "lucide-react";
import { useAccount, useBalance, useDisconnect, usePublicClient, useReadContract, useReadContracts, useSwitchChain, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useSuiWallet } from "@/lib/suiWallet";
import { parseUnits, formatUnits, type Address } from "viem";
import { useQuery } from "@tanstack/react-query";
import type { ExtendedChain, Token as LifiToken } from "@lifi/types";
import type { RouteExtended } from "@lifi/sdk";
import { getChainConfig } from "@/config/chains";
import { erc20Abi, factoryAbi, poolAbi, platformFeeRouterV2Abi, wethAbi } from "@/config/abis";
import { useTokenList, TokenListEntry, NATIVE_ETH_ADDRESS } from "@/hooks/useTokenList";
import { useTokenBalance } from "@/hooks/useTokenBalance";
import { useV2LaunchByToken } from "@/hooks/v2/useV2LaunchByToken";
import { useV2Quote } from "@/hooks/v2/useV2Quote";
import { useV2Swap } from "@/hooks/v2/useV2Swap";
import { v4DirectSide, isLaunchPairCurrency } from "@/lib/v2/swapPagePair";
import { quoteV4Hop } from "@/lib/v2/hopQuote";
import { planV4Hop } from "@/lib/v2/hopEncode";
import { getV2Chain } from "@/config/v2";
import { tokenHref } from "@/lib/routes";
import { isLocallyRouted } from "@/lib/swapRouting";
import { useSubdomain } from "@/lib/subdomain-context";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useLifiQuote } from "@/hooks/useLifiQuote";
import { useLifiTokenList, balanceKey } from "@/hooks/useLifiTokenList";
import { checkSecondHop, describeSecondHopBlock } from "@/lib/secondHopGuard";
import { loadPendingRoute, clearPendingRoute } from "@/lib/lifiRoutePersistence";
import { findRoute } from "@/lib/findRoute";
import { chainConstants } from "@/config/chainConstants";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Button } from "@/components/ui/Button";
import { PriceChart } from "@/components/swap/PriceChart";
import { AdBanner } from "@/components/AdBanner";
import { TokenSelector } from "@/components/swap/TokenSelector";
import { ChainSelect } from "@/components/swap/ChainSelect";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { LifiTokenSelect } from "@/components/swap/LifiTokenSelect";
import { WalletStatus } from "@/components/swap/WalletStatus";
import { MoonPayBuyPanel } from "@/components/swap/MoonPayBuyPanel";
import { CrossChainProgress } from "@/components/swap/CrossChainProgress";
import { routeOutcome, lifiScanUrl, type RouteOutcome } from "@/lib/lifiOutcome";
import { SlippageSettings, useSlippage } from "@/components/swap/SlippageSettings";
import { formatTokenAmount, formatNumber, formatInputAmount, formatUsd } from "@/lib/format";
import { FEE, bpsToPercent } from "@/lib/home/feeRouting";

const FEE_TIERS = [500, 3000, 10000] as const;
const NATIVE_GAS_BUFFER = "0.0005"; // reserved so a native-ETH MAX click doesn't leave zero gas for the tx itself

// LI.FI's own chain ids for Solana and Sui (neither is a real EVM chain id)
// and the address it uses to mean "this chain's native gas token" on any
// chain, EVM, SVM, or Move VM.
const LIFI_SOLANA_CHAIN_ID = 1151111081099710;
const LIFI_SUI_CHAIN_ID = 9270000000000000;
const LIFI_NATIVE_ADDRESS = "0x0000000000000000000000000000000000000000";

// Extra intermediate tokens findRoute() will try as a second hop when no
// direct pair exists come from chainConstants(slug).hubTokens. WETH is always
// tried first inside findRoute itself — that list is only for chain-specific
// stable hubs beyond that (e.g. USDG on Robinhood chain, which is what unlocks
// USDe since USDe only pairs with USDG, never directly with WETH).

export default function SwapPage() {
  const { chain } = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(chain);
  const { isTelegram } = useTelegramWebApp();
  const { address, chainId: connectedChainId } = useAccount();
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();
  const { disconnect: disconnectEvm } = useDisconnect();
  const { slippage, setSlippage } = useSlippage();
  const { tokens: tokenList } = useTokenList(chainConfig);
  const subdomain = useSubdomain();

  const nativeEntry = tokenList.find((t) => t.isNative) ?? null;
  const wethEntry = tokenList.find((t) => t.address.toLowerCase() === chainConfig?.wethAddress.toLowerCase()) ?? null;

  const [tokenIn, setTokenIn] = useState<TokenListEntry | null>(null);
  const [tokenOut, setTokenOut] = useState<TokenListEntry | null>(null);
  const [amountIn, setAmountIn] = useState("");

  useEffect(() => {
    if (!tokenIn && nativeEntry) setTokenIn(nativeEntry);
    if (!tokenOut && tokenList.length > 1) {
      setTokenOut(tokenList.find((t) => !t.isNative && t.address !== wethEntry?.address) ?? null);
    }
  }, [tokenList, nativeEntry, wethEntry, tokenIn, tokenOut]);

  const { value: tokenInBalance, refetch: refetchTokenInBalance } = useTokenBalance(tokenIn, chainConfig?.chainId);
  // Not used for display here (TokenSelector renders "You receive"'s own
  // balance internally) — only kept for its refetch handle. wagmi dedupes
  // identical queries across every call site with the same args, so
  // refetching from here still updates TokenSelector's own subscription to
  // the same underlying balance.
  const { refetch: refetchTokenOutBalance } = useTokenBalance(tokenOut, chainConfig?.chainId);

  // --- Cross-chain (LI.FI) swap: "From"/"To" default to this chain itself
  // (same-chain mode, everything else below unchanged); picking any other
  // LI.FI-supported chain (EVM or Solana) on EITHER side routes the trade
  // through LI.FI instead of the local pool router, which only knows this
  // chain's own pools. ---
  const { publicKey: solanaPublicKey, connecting: solanaConnecting, disconnect: disconnectSolana } = useWallet();
  const { setVisible: setSolanaModalVisible } = useWalletModal();
  const suiWallet = useSuiWallet();
  const { openConnectModal } = useConnectModal();
  const lifiQuote = useLifiQuote();
  const [fromChainId, setFromChainId] = useState(0);
  const [toChainId, setToChainId] = useState(0);
  const [lifiChains, setLifiChains] = useState<ExtendedChain[]>([]);
  const [ccTokenIn, setCcTokenIn] = useState<LifiToken | null>(null);
  const [ccTokenOut, setCcTokenOut] = useState<LifiToken | null>(null);
  const [ccAmountIn, setCcAmountIn] = useState("");
  const [ccStatusText, setCcStatusText] = useState<string | null>(null);
  const [pendingResumeRoute, setPendingResumeRoute] = useState<RouteExtended | null>(null);

  useEffect(() => {
    setPendingResumeRoute(loadPendingRoute());
  }, []);
  const [bridgeNotice, setBridgeNotice] = useState<string | null>(null);
  // A refunded, partial or failed transfer is reported as a warning with a link to LI.FI's explorer, never as "complete".
  const [bridgeWarning, setBridgeWarning] = useState<{ text: string; link: string | null } | null>(null);
  // True only while genuinely waiting on the second (same-chain) swap after
  // a bridge lands as ETH — distinct from bridgeNotice itself, which is
  // also used for the "fully done, nothing left to confirm" case. Drives
  // both the "Step 1 of 2" framing above and the Swap button highlight
  // below so it's obvious another confirmation is still needed.
  const [awaitingSecondHop, setAwaitingSecondHop] = useState(false);
  // The address leg 1's bridged ETH was actually delivered to. Leg 2 is an
  // ordinary same-chain swap signed by whatever wallet is connected when the
  // user clicks — which is NOT necessarily this one. Holding onto it is what
  // lets checkSecondHop refuse to spend a different wallet's own ETH. See
  // lib/secondHopGuard.ts for the full failure mode.
  const [secondHopRecipient, setSecondHopRecipient] = useState<string | null>(null);
  const [tab, setTab] = useState<"swap" | "buy">("swap");

  function handleContinueToSwapFromBuy(purchasedChainId: number) {
    setTab("swap");
    setFromChainId(purchasedChainId);
    setCcTokenIn(null);
    lifiQuote.reset();
    setBridgeNotice(null);
    setAwaitingSecondHop(false);
    setSecondHopRecipient(null);
  }

  useEffect(() => {
    if (!chainConfig) return;
    if (fromChainId === 0) setFromChainId(chainConfig.chainId);
    if (toChainId === 0) setToChainId(chainConfig.chainId);
  }, [chainConfig, fromChainId, toChainId]);

  useEffect(() => {
    // Testnets have no business in a production swap picker.
    lifiQuote.getSupportedChains().then((chains) => setLifiChains(chains.filter((c) => c.mainnet))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Our own router only exists on this chain — anything else (a different
  // source chain, a different destination chain, or even a same-chain swap
  // on some other chain entirely) has to go through LI.FI instead.
  // A chain without our V3 router (a V4-only chain such as Elysium) has no local routing at all: every swap there,
  // same-chain included, goes through LI.FI with its token lists, exactly as a swap on a foreign chain does, and
  // Ignition X launches trade on their own token pages (their V4 buy/sell panel).
  const localRouting = isLocallyRouted(chainConfig);
  const useLifi = !!chainConfig && (!localRouting || fromChainId !== chainConfig.chainId || toChainId !== chainConfig.chainId);
  const fromIsHere = localRouting && fromChainId === chainConfig!.chainId;
  const toIsHere = localRouting && toChainId === chainConfig!.chainId;

  // Sui <-> this chain has zero route candidates in either direction on
  // LI.FI (confirmed live: plain /quote AND the broader /advanced/routes
  // search both return nothing, not just filtered-out candidates) — Solana
  // works fine both ways, and Solana<->Sui works both ways too, so Sui is
  // only ever a dead end specifically against this chain. Hiding it here
  // stops that specific pairing from being selectable at all instead of
  // surfacing a "no available quotes" error after the user's already typed
  // an amount and waited for a quote.
  //
  // Sui is ALSO hidden entirely inside Telegram — confirmed live that the
  // custom WalletConnect-backed Sui wallet (lib/suiWalletConnect.ts, no
  // ready-made package exists for Sui unlike Solana's official adapter)
  // doesn't actually work there. Solana's connect fine via its official WC
  // adapter, so only Sui needs this carve-out.
  const suiUnavailable = (c: ExtendedChain) => isTelegram && c.id === LIFI_SUI_CHAIN_ID;

  const fromChainOptions = useMemo(() => {
    const base = lifiChains.filter((c) => !suiUnavailable(c));
    if (!chainConfig) return base;
    if (toChainId === chainConfig.chainId) return base.filter((c) => c.id !== LIFI_SUI_CHAIN_ID);
    if (toChainId === LIFI_SUI_CHAIN_ID) return base.filter((c) => c.id !== chainConfig.chainId);
    return base;
  }, [lifiChains, toChainId, chainConfig, isTelegram]);

  const toChainOptions = useMemo(() => {
    const base = lifiChains.filter((c) => !suiUnavailable(c));
    if (!chainConfig) return base;
    if (fromChainId === chainConfig.chainId) return base.filter((c) => c.id !== LIFI_SUI_CHAIN_ID);
    if (fromChainId === LIFI_SUI_CHAIN_ID) return base.filter((c) => c.id !== chainConfig.chainId);
    return base;
  }, [lifiChains, fromChainId, chainConfig, isTelegram]);

  // Resolves whichever wallet actually controls funds on a given LI.FI
  // chain id — EVM chains all share the one wagmi `address`, but Solana and
  // Sui are entirely separate wallets/address formats.
  function resolveWalletAddress(chainId: number): string | undefined {
    if (chainId === LIFI_SOLANA_CHAIN_ID) return solanaPublicKey?.toBase58();
    if (chainId === LIFI_SUI_CHAIN_ID) return suiWallet.account?.address;
    return address;
  }

  // Renders which wallet (if any) is live for a given side of the trade —
  // "From" and "To" can each sit on a different chain type with its own
  // independently-connected wallet, so this is shown for BOTH sides
  // regardless of whether that side is currently missing a connection.
  function renderWalletRow(side: "From" | "To", chainId: number) {
    if (chainId === LIFI_SOLANA_CHAIN_ID) {
      return (
        <WalletStatus
          side={side}
          kind="solana"
          address={solanaPublicKey?.toBase58()}
          connecting={solanaConnecting}
          onConnect={() => setSolanaModalVisible(true)}
          onDisconnect={() => disconnectSolana().catch(() => {})}
        />
      );
    }
    if (chainId === LIFI_SUI_CHAIN_ID) {
      return (
        <WalletStatus
          side={side}
          kind="sui"
          address={suiWallet.account?.address}
          connecting={suiWallet.connecting}
          onConnect={() => suiWallet.wallets[0] && suiWallet.connect(suiWallet.wallets[0].name)}
          onDisconnect={() => suiWallet.disconnect()}
          disabledReason={isTelegram ? "Not available in Telegram" : undefined}
        />
      );
    }
    return (
      <WalletStatus
        side={side}
        kind="evm"
        networkName={lifiChains.find((c) => c.id === chainId)?.name}
        address={address}
        onConnect={() => openConnectModal?.()}
        onDisconnect={() => disconnectEvm()}
      />
    );
  }

  const isSolanaSource = fromChainId === LIFI_SOLANA_CHAIN_ID;
  const isSuiSource = fromChainId === LIFI_SUI_CHAIN_ID;
  const crossChainFromAddress = resolveWalletAddress(fromChainId);

  // See useLifiQuote.ts's quoteFromAddress comment — this catches a wallet
  // switch that happened between fetching the quote and hitting Swap
  // (the "wallet signing is not the same" bug), so the UI can force a
  // re-quote instead of letting Swap execute a route built for a wallet
  // that's no longer connected.
  const quoteWalletStale = Boolean(
    lifiQuote.quoteFromAddress &&
      crossChainFromAddress &&
      lifiQuote.quoteFromAddress.toLowerCase() !== crossChainFromAddress.toLowerCase()
  );

  // LI.FI defaults `toAddress` to `fromAddress` when omitted — fine within
  // one VM (EVM->EVM), but wrong the moment source and destination are
  // different address formats (an EVM address isn't valid on Solana/Sui and
  // vice versa), which is exactly what produced "Invalid toAddress" errors
  // on EVM<->Solana swaps. Always resolving this explicitly, from whichever
  // wallet actually controls funds on the DESTINATION chain, is what a
  // cross-VM swap requires — both wallets need to be connected for those.
  const isSolanaDest = toChainId === LIFI_SOLANA_CHAIN_ID;
  const isSuiDest = toChainId === LIFI_SUI_CHAIN_ID;
  const crossChainToAddress = resolveWalletAddress(toChainId);

  const ccParsedAmountIn = useMemo(() => {
    try {
      return ccAmountIn && ccTokenIn ? parseUnits(ccAmountIn, ccTokenIn.decimals) : 0n;
    } catch {
      return 0n;
    }
  }, [ccAmountIn, ccTokenIn]);

  const handleGetCrossChainQuote = async () => {
    if (!chainConfig || !crossChainFromAddress || !crossChainToAddress) return;

    // Source can be this chain's own token list (e.g. swapping a Robinhood
    // project token out to another chain) or a foreign chain's LI.FI token
    // list — whichever side "From" is currently pointed at.
    let fromTokenAddress: string | undefined;
    let fromAmountWei: bigint;
    if (fromIsHere) {
      if (!tokenIn || parsedAmountIn === 0n) return;
      fromTokenAddress = tokenIn.isNative ? LIFI_NATIVE_ADDRESS : tokenIn.address;
      fromAmountWei = parsedAmountIn;
    } else {
      if (!ccTokenIn || ccParsedAmountIn === 0n) return;
      fromTokenAddress = ccTokenIn.address;
      fromAmountWei = ccParsedAmountIn;
    }

    // When landing on this chain, LI.FI always targets native ETH — the
    // deepest-liquidity asset here and the one findRoute() below already
    // knows how to swap into any project token. Freshly launched project
    // tokens are too new/illiquid for LI.FI's own route discovery to find
    // directly, so this two-step handoff (LI.FI -> ETH -> same-chain
    // router -> project token) is deliberate, not a fallback. Landing on
    // any OTHER chain targets whatever token the user actually picked —
    // there's no local router to hand off to over there.
    const destTokenAddress = toIsHere ? LIFI_NATIVE_ADDRESS : ccTokenOut?.address;
    if (!destTokenAddress) return;

    setBridgeNotice(null);
    setAwaitingSecondHop(false);
    setSecondHopRecipient(null);
    try {
      await lifiQuote.fetchQuote({
        fromChainId,
        fromTokenAddress,
        fromAddress: crossChainFromAddress,
        fromAmount: fromAmountWei.toString(),
        toChainId,
        toTokenAddress: destTokenAddress,
        toAddress: crossChainToAddress,
        slippage: slippage / 100,
      });
    } catch {
      // surfaced via lifiQuote.error
    }
  };

  // The message for a transfer that LI.FI finished without delivering what was asked (see lib/lifiOutcome.ts). Returns
  // null when the route really completed.
  const outcomeWarning = (o: RouteOutcome, sourceChainName: string, destChainName: string, symbol: string) => {
    const link = o.sourceTxHash ? lifiScanUrl(o.sourceTxHash) : o.lastTxLink;
    if (o.kind === "refunded")
      return { link, text: `This swap was refunded: the bridge couldn't complete it, so your funds went back to your wallet on ${sourceChainName}. They may come back as the bridge's own token (often USDC or WETH) rather than the one you sent, and gas for the attempt isn't refunded. You can try again with a fresh quote.` };
    if (o.kind === "partial")
      return { link, text: `This swap arrived as a different token: the bridge delivered its own token on ${destChainName} instead of ${symbol}, which can happen when liquidity is short. Check your wallet on ${destChainName}; you can swap it into ${symbol} from this page.` };
    if (o.kind === "failed")
      return { link, text: `This swap didn't complete${o.detail ? `: ${o.detail}` : "."} Check your wallet on ${sourceChainName} before trying again.` };
    if (o.kind === "pending")
      return { link, text: "This swap is still being processed by the bridge. Follow it on LI.FI's explorer; the funds arrive or are refunded automatically." };
    return null;
  };

  const handleCrossChainSwap = async () => {
    if (!lifiQuote.quote || !chainConfig || !crossChainFromAddress) return;
    setBridgeNotice(null);
    setBridgeWarning(null);
    setAwaitingSecondHop(false);
    setSecondHopRecipient(null);
    try {
      const result = await lifiQuote.executeQuote(lifiQuote.quote, crossChainFromAddress, (r) => {
        const last = r.steps[r.steps.length - 1];
        const action = last?.execution?.actions?.[last.execution.actions.length - 1];
        setCcStatusText(action?.message ?? last?.execution?.status ?? null);
      });

      const sourceChainName = lifiChains.find((c) => c.id === fromChainId)?.name ?? "the source chain";
      const destName = lifiChains.find((c) => c.id === toChainId)?.name ?? "the destination chain";
      const warning = outcomeWarning(routeOutcome(result), sourceChainName, destName, ccTokenOut?.symbol ?? tokenOut?.symbol ?? "the token you chose");
      if (warning) {
        // Nothing (or not the requested token) arrived: no "complete" message and no second swap set up on funds
        // that are not there.
        setBridgeWarning(warning);
        lifiQuote.reset();
        setCcStatusText(null);
        return;
      }

      if (toIsHere && nativeEntry) {
        // Only drop into same-chain mode when there's a real second leg left
        // (landed ETH still needs a local swap into a project token) — when
        // the destination the user picked WAS native ETH, the trade is
        // already fully done, so the form should stay exactly as the user
        // set it up (still showing the cross-chain pair they defined) and
        // just let balances catch up via their own 5s poll, instead of
        // silently reassigning "From" to ETH and switching off cross-chain
        // mode underneath them.
        const stillNeedsSecondHop = tokenOut && !tokenOut.isNative;
        if (stillNeedsSecondHop) {
          const last = result.steps[result.steps.length - 1];
          const landed = last?.execution?.toAmount ?? result.toAmountMin ?? result.toAmount;
          if (landed) {
            setTokenIn(nativeEntry);
            setAmountIn(formatInputAmount(BigInt(landed), 18, 8));
          }
          setFromChainId(chainConfig.chainId);
          setToChainId(chainConfig.chainId);
          setBridgeNotice(`Bridge complete — continue below to swap into ${tokenOut!.symbol}.`);
          // Bind leg 2 to the wallet that actually received the bridged ETH.
          setSecondHopRecipient(lifiQuote.quoteToAddress ?? crossChainToAddress ?? null);
          setAwaitingSecondHop(true);
        } else {
          setBridgeNotice("Swap complete — ETH has landed in your wallet.");
          setAwaitingSecondHop(false);
        }
      } else {
        const destChainName = lifiChains.find((c) => c.id === toChainId)?.name ?? "the destination chain";
        setBridgeNotice(`Swap complete — ${ccTokenOut?.symbol ?? "funds"} landed on ${destChainName}.`);
        if (fromIsHere) setAmountIn("");
      }

      lifiQuote.reset();
      setCcAmountIn("");
      setCcStatusText(null);
      setCcTokenIn(null);
      setCcTokenOut(null);
    } catch {
      // surfaced via lifiQuote.error
    }
  };

  // Picks up a swap that was still in flight when the tab was last closed
  // or reloaded — see lib/lifiRoutePersistence.ts. Deliberately doesn't
  // reuse the page's current fromChainId/toChainId/tokenOut state for the
  // completion messaging below: after a reload those are back to their
  // defaults and no longer describe what this persisted route actually is,
  // so everything is read off the resumed route object itself instead.
  const handleResumeSwap = async () => {
    if (!chainConfig || !pendingResumeRoute || !nativeEntry) return;
    setBridgeNotice(null);
    setBridgeWarning(null);
    setAwaitingSecondHop(false);
    setSecondHopRecipient(null);
    try {
      const result = await lifiQuote.resumeQuote(pendingResumeRoute, (r) => {
        const last = r.steps[r.steps.length - 1];
        const action = last?.execution?.actions?.[last.execution.actions.length - 1];
        setCcStatusText(action?.message ?? last?.execution?.status ?? null);
      });

      const resumeWarning = outcomeWarning(
        routeOutcome(result),
        lifiChains.find((c) => c.id === result.fromChainId)?.name ?? "the source chain",
        lifiChains.find((c) => c.id === result.toChainId)?.name ?? "the destination chain",
        result.toToken.symbol,
      );
      if (resumeWarning) {
        setBridgeWarning(resumeWarning);
        setPendingResumeRoute(null);
        setCcStatusText(null);
        return;
      }

      const destIsHere = result.toChainId === chainConfig.chainId;
      if (destIsHere) {
        const last = result.steps[result.steps.length - 1];
        const landed = last?.execution?.toAmount ?? result.toAmountMin ?? result.toAmount;
        if (landed) {
          setTokenIn(nativeEntry);
          setAmountIn(formatInputAmount(BigInt(landed), 18, 8));
        }
        setFromChainId(chainConfig.chainId);
        setToChainId(chainConfig.chainId);
        setBridgeNotice("Bridge complete — ETH has landed in your wallet. Continue below if you meant to swap into a specific token.");
      } else {
        const destChainName = lifiChains.find((c) => c.id === result.toChainId)?.name ?? "the destination chain";
        setBridgeNotice(`Swap complete — ${result.toToken.symbol} landed on ${destChainName}.`);
      }

      setPendingResumeRoute(null);
      setCcStatusText(null);
    } catch {
      // surfaced via lifiQuote.error
    }
  };

  const handleDismissPendingRoute = () => {
    clearPendingRoute();
    setPendingResumeRoute(null);
  };

  // Only for pool discovery / quoting — Uniswap pools only ever exist against
  // the real WETH contract, never against our UI's native-ETH placeholder address.
  const poolLookupAddress = (t: TokenListEntry | null): `0x${string}` | undefined =>
    t?.isNative ? chainConfig?.wethAddress : t?.address;

  // --- Wrap/unwrap detection (native ETH <-> WETH), fully separate from pool swaps ---
  const isWethTarget = (t: TokenListEntry | null) => t?.address.toLowerCase() === chainConfig?.wethAddress.toLowerCase();
  const isWrapPair =
    (!!tokenIn?.isNative && isWethTarget(tokenOut)) ||
    (!!tokenOut?.isNative && isWethTarget(tokenIn));
  const isWrapping = !!tokenIn?.isNative; // true = ETH -> WETH (deposit), false = WETH -> ETH (withdraw)

  // --- Regular pool-swap plumbing ---
  const isEthIn = !!tokenIn?.isNative;
  const projectToken = tokenIn?.isNative ? tokenOut : tokenOut?.isNative ? tokenIn : tokenOut;
  const wethSideToken = tokenIn?.isNative || tokenOut?.isNative ? wethEntry : (isEthIn ? tokenIn : tokenOut);
  const projectTokenIsToken0 =
    !!projectToken && !!wethSideToken && BigInt(projectToken.address) < BigInt(wethSideToken.address);

  // --- Direct-pool lookup, kept exactly as before: purely for the chart/tick
  // display, which only makes sense for a literal direct pair anyway. This is
  // now fully decoupled from swap quoting/execution below. ---
  const { data: poolResults } = useReadContracts({
    contracts: tokenIn && tokenOut && chainConfig && !isWrapPair
      ? FEE_TIERS.map((fee) => ({
          address: chainConfig.uniswapFactoryAddress,
          abi: factoryAbi,
          functionName: "getPool" as const,
          args: [
            tokenIn.isNative ? chainConfig.wethAddress : tokenIn.address,
            tokenOut.isNative ? chainConfig.wethAddress : tokenOut.address,
            fee,
          ] as const,
          chainId: chainConfig.chainId,
        }))
      : [],
    query: { enabled: !!tokenIn && !!tokenOut && !!chainConfig && !isWrapPair },
  });

  type FeeTier = (typeof FEE_TIERS)[number];

  const candidatePools = useMemo<{ pool: `0x${string}`; fee: number }[]>(() => {
    if (!poolResults) return [];
    const results: { pool: `0x${string}`; fee: number }[] = [];
    FEE_TIERS.forEach((fee, i) => {
      const r = poolResults[i];
      if (r?.status === "success" && r.result !== "0x0000000000000000000000000000000000000000") {
        results.push({ pool: r.result as `0x${string}`, fee });
      }
    });
    return results;
  }, [poolResults]);

  const { data: liquidityResults } = useReadContracts({
    contracts: candidatePools.map((c) => ({
      address: c.pool,
      abi: poolAbi,
      functionName: "liquidity" as const,
      chainId: chainConfig?.chainId,
    })),
    query: { enabled: candidatePools.length > 0 },
  });

  const foundTier = useMemo<{ pool: `0x${string}`; fee: number; liquidity: bigint } | null>(() => {
    if (!liquidityResults || candidatePools.length === 0) return null;
    let best: { pool: `0x${string}`; fee: number; liquidity: bigint } | null = null;
    candidatePools.forEach((c, i) => {
      const r = liquidityResults[i];
      const liq = r?.status === "success" ? (r.result as bigint) : 0n;
      if (liq > 0n && (!best || liq > best.liquidity)) {
        best = { pool: c.pool, fee: c.fee, liquidity: liq };
      }
    });
    return best;
  }, [liquidityResults, candidatePools]);

  const poolAddress = foundTier?.pool;
  const hasPool = !!foundTier; // direct pair only — chart/tick display purposes
  const activeFee = foundTier?.fee ?? 3000;

  const { data: slot0 } = useReadContract({
    address: poolAddress as `0x${string}`, abi: poolAbi, functionName: "slot0",
    chainId: chainConfig?.chainId,
    query: { enabled: hasPool && !isWrapPair, refetchInterval: 6000 },
  });

  const parsedAmountIn = useMemo(() => {
    try { return amountIn && tokenIn ? parseUnits(amountIn, tokenIn.decimals) : 0n; } catch { return 0n; }
  }, [amountIn, tokenIn]);

  // Cross-chain quotes previously only ever (re)fetched on an explicit
  // button click — changing "You pay" after a quote already loaded left the
  // stale quote (and its stale amount) sitting there with no visual
  // indication anything was out of date, since only the ccAmountIn input
  // (the OTHER side's amount field, used when fromIsHere is false) called
  // lifiQuote.reset() on change. Debounced auto-refetch on any input that
  // actually feeds the quote closes that gap for both sides at once,
  // matching how the same-chain form already recalculates as you type.
  const AUTO_QUOTE_DEBOUNCE_MS = 700;
  useEffect(() => {
    if (!useLifi || !chainConfig) return;
    if (!crossChainFromAddress || !crossChainToAddress) return;
    const amountReady = fromIsHere ? parsedAmountIn > 0n : ccParsedAmountIn > 0n;
    if (!amountReady) return;
    if (!toIsHere && !ccTokenOut) return;
    const timer = setTimeout(() => {
      handleGetCrossChainQuote();
    }, AUTO_QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    useLifi, chainConfig, fromChainId, toChainId, crossChainFromAddress, crossChainToAddress,
    fromIsHere, toIsHere, tokenIn?.address, ccTokenIn?.address, ccTokenOut?.address,
    parsedAmountIn, ccParsedAmountIn,
  ]);

  // --- Route discovery for the actual swap: direct pair OR multi-hop via
  // WETH / the chain's hubTokens. This is what gates whether the Swap button is usable,
  // independent of whether a *direct* pool exists. ---
  const tokenInAddr = poolLookupAddress(tokenIn);
  const tokenOutAddr = poolLookupAddress(tokenOut);

  // An Ignition X V2 launch lives in a Uniswap V4 pool that this page's V3 router cannot route through. Against
  // its own pair currency (ETH, USDG or cbBTC) it is quoted and swapped here through the V4 path the token page
  // uses (useV2Quote / useV2Swap); against anything else the page offers to switch the other side to that
  // currency (lib/v2/swapPagePair.ts). Nothing changes for a V1 launch or any other token, and with the V2 switch
  // off the lookups are never sent.
  const { data: v2LaunchOut, isLoading: v2OutPending } = useV2LaunchByToken(chainConfig, tokenOut && !tokenOut.isNative ? tokenOut.address : undefined);
  const { data: v2LaunchIn, isLoading: v2InPending } = useV2LaunchByToken(chainConfig, tokenIn && !tokenIn.isNative ? tokenIn.address : undefined);
  const v2Launch = !useLifi ? (v2LaunchOut ?? v2LaunchIn ?? null) : null;
  // Until the lookup has answered it is not known whether a V3 route is the right thing to look for, so the
  // "No route found" message waits for it (the quote itself is only skipped for a confirmed V2 launch).
  const v2LookupPending = !useLifi && (v2OutPending || v2InPending);
  const v4Side = v4DirectSide(v2Launch, tokenIn, tokenOut);
  const v4Quote = useV2Quote(v4Side ? v2Launch : null, chainConfig?.chainId, v4Side ?? "buy", v4Side ? parsedAmountIn : 0n);
  // Against any other token: a V3 leg to or from the pair currency and the launch's V4 pool, in one router call
  // (lib/v2/hopQuote.ts, lib/v2/hopEncode.ts).
  const hopSide: "buy" | "sell" | null =
    v2Launch && !v4Side && tokenIn && tokenOut
      ? tokenOut.address.toLowerCase() === v2Launch.token_address.toLowerCase() ? "buy" : "sell"
      : null;
  const hopOther = hopSide === "buy" ? tokenIn : hopSide === "sell" ? tokenOut : null;
  const v2Chain = chainConfig ? getV2Chain(chainConfig.chainId) : undefined;
  const publicClient = usePublicClient({ chainId: chainConfig?.chainId });
  const hopQuery = useQuery({
    queryKey: ["v4Hop", chainConfig?.slug, v2Launch?.token_address, hopSide, hopOther?.address, parsedAmountIn.toString()],
    queryFn: () =>
      quoteV4Hop({
        client: publicClient!, chain: chainConfig!, v2: v2Chain!, launch: v2Launch!, side: hopSide!,
        other: { address: hopOther!.address as Address, isNative: !!hopOther!.isNative }, amountIn: parsedAmountIn,
      }),
    enabled: !!hopSide && !!hopOther && !!v2Chain && !!publicClient && !!chainConfig && parsedAmountIn > 0n,
    staleTime: 10_000,
    retry: 1,
  });
  // No V3 route between the other token and the pair currency: the page then offers the pair currency instead.
  const hopNoRoute = !!hopSide && parsedAmountIn > 0n && hopQuery.isFetched && !hopQuery.isFetching && hopQuery.data === null;
  const tradeSide = v4Side ?? (hopNoRoute ? null : hopSide);
  // Set for any V2 launch trade this page sends: direct against its pair currency, or through a V3 leg.
  const v4Launch = tradeSide ? v2Launch : null;
  const trade = v4Side
    ? { amountOut: v4Quote.amountOut, snipeBps: v4Quote.snipeBps, isFetching: v4Quote.isFetching, error: v4Quote.error as Error | null }
    : { amountOut: hopQuery.data?.amountOut, snipeBps: hopQuery.data?.snipeBps ?? 0, isFetching: hopQuery.isFetching, error: hopQuery.error as Error | null };
  const v4Swap = useV2Swap(v4Launch, chainConfig?.chainId);
  const [v4Done, setV4Done] = useState<string | null>(null);
  // A confirmation belongs to the swap it reports, not to the next amount or pair typed in.
  useEffect(() => setV4Done(null), [amountIn, tokenIn, tokenOut]);
  // The pair currency's own list entry, to offer as the other side when the chosen pair needs a hop.
  const v2PairEntry = v2Launch && !v4Side ? tokenList.find((t) => isLaunchPairCurrency(v2Launch, t)) ?? null : null;

  const { data: route, isFetching: isRouting } = useQuery({
    queryKey: ["swapRoute", chainConfig?.slug, tokenInAddr, tokenOutAddr, parsedAmountIn.toString()],
    queryFn: () => findRoute(chainConfig!, tokenInAddr!, tokenOutAddr!, parsedAmountIn, chainConstants(chainConfig!.slug).hubTokens),
    enabled: !!chainConfig && !!tokenInAddr && !!tokenOutAddr && !isWrapPair && !v2Launch,
    staleTime: 10_000,
  });

  const hasRoute = !!route;
  const isMultihop = (route?.hops.length ?? 0) > 2;
  // A V4 quote is already net of the pool's 1% fee and any creator tax (the Quoter runs the swap through the hook).
  const grossOut = route ? route.amountOut : v4Launch ? (trade.amountOut ?? 0n) : 0n;

  // Cross-chain quotes landing on this chain always resolve to native ETH
  // (see handleGetCrossChainQuote) — when the user's actual destination
  // token is something else (e.g. a project token), the "You receive"
  // number needs to reflect what that ETH is actually worth in the TARGET
  // token, not the raw ETH amount. Previously this showed the ETH figure
  // unconverted right next to the target token's own selector, reading as
  // if that were the target-token amount (e.g. "0.038 STAG" when 0.038 was
  // actually ETH) — this is what a mismatched-looking quote traced back to.
  const crossChainEthAmount = useLifi && toIsHere && lifiQuote.quote ? BigInt(lifiQuote.quote.estimate.toAmount) : 0n;

  // LI.FI always lands as native ETH when the destination is this chain
  // (see handleGetCrossChainQuote's comment) — picking a specific project
  // token as "To" means a SECOND, separate same-chain swap still has to
  // happen after the bridge lands, which is the "cinematic is unclear"
  // multi-step flow this drives both the upfront notice and the
  // step-2-ready button highlight below.
  const needsSecondHop = useLifi && toIsHere && !!tokenOut && !tokenOut.isNative;

  const { data: secondHopRoute, isFetching: isRoutingSecondHop } = useQuery({
    queryKey: ["crossChainSecondHop", chainConfig?.slug, tokenOut?.address, crossChainEthAmount.toString()],
    queryFn: () =>
      findRoute(chainConfig!, chainConfig!.wethAddress, tokenOut!.address, crossChainEthAmount, chainConstants(chainConfig!.slug).hubTokens),
    enabled: !!chainConfig && useLifi && toIsHere && !!tokenOut && !tokenOut.isNative && crossChainEthAmount > 0n,
    staleTime: 10_000,
  });

  const { data: feeBps } = useReadContract({
    address: chainConfig?.platformFeeRouterV2Address,
    abi: platformFeeRouterV2Abi,
    functionName: "swapFeeBps",
    chainId: chainConfig?.chainId,
    query: { enabled: !!chainConfig?.platformFeeRouterV2Address && !isWrapPair },
  });

  // The V3 router's platform fee is not charged on a V4 swap: the launch's hook takes its own fee.
  const platformFeeAmount = feeBps && !v4Launch ? (grossOut * feeBps) / 10000n : 0n;
  const netOut = grossOut - platformFeeAmount;
  const minOut = netOut > 0n ? (netOut * BigInt(Math.floor((100 - slippage) * 100))) / 10000n : 0n;

  const rate = grossOut && parsedAmountIn
    ? Number(formatUnits(grossOut, tokenOut?.decimals ?? 18)) / Number(formatUnits(parsedAmountIn, tokenIn?.decimals ?? 18))
    : null;

  // --- Chart fallback: when there's no direct pair pool (e.g. ETH<->USDe,
  // which only routes via USDG) but a route was still found, chart whichever
  // leg of that route actually involves the project token — its own real,
  // most-liquid pool — instead of leaving the chart blank. ---
  const fallbackLeg = useMemo(() => {
    if (hasPool || !route || !projectToken || route.hops.length < 2) return null;
    const isProjectTokenFirst = route.hops[0].toLowerCase() === projectToken.address.toLowerCase();
    return isProjectTokenFirst
      ? { a: route.hops[0], b: route.hops[1], fee: route.fees[0] }
      : { a: route.hops[route.hops.length - 2], b: route.hops[route.hops.length - 1], fee: route.fees[route.fees.length - 1] };
  }, [hasPool, route, projectToken]);

  const { data: fallbackPoolAddress } = useReadContract({
    address: chainConfig?.uniswapFactoryAddress,
    abi: factoryAbi,
    functionName: "getPool",
    args: fallbackLeg ? [fallbackLeg.a, fallbackLeg.b, fallbackLeg.fee] : undefined,
    chainId: chainConfig?.chainId,
    query: { enabled: !!fallbackLeg && !!chainConfig },
  });

  const chartPoolAddress = hasPool ? poolAddress : (fallbackPoolAddress as `0x${string}` | undefined);
  const chartProjectTokenIsToken0 =
    hasPool || !fallbackLeg || !projectToken
      ? projectTokenIsToken0
      : BigInt(projectToken.address) <
        BigInt(fallbackLeg.a.toLowerCase() === projectToken.address.toLowerCase() ? fallbackLeg.b : fallbackLeg.a);

  // --- Fee liquidification: only needed when the swap's output token isn't
  // already WETH. Converts just the fee slice to WETH before it reaches the
  // fee recipient, so revenue never scatters across every launched token. ---
  const tokenOutIsWeth = !!tokenOutAddr && tokenOutAddr.toLowerCase() === chainConfig?.wethAddress.toLowerCase();

  const { data: feeRoute } = useQuery({
    queryKey: ["feeLiquidationRoute", chainConfig?.slug, tokenOutAddr, platformFeeAmount.toString()],
    queryFn: () => findRoute(chainConfig!, tokenOutAddr!, chainConfig!.wethAddress, platformFeeAmount, chainConstants(chainConfig!.slug).hubTokens),
    enabled: !!chainConfig && !!tokenOutAddr && !tokenOutIsWeth && platformFeeAmount > 0n && !isWrapPair,
    staleTime: 10_000,
  });

  const feeLiquidationPath: `0x${string}` = tokenOutIsWeth ? "0x" : (feeRoute?.path ?? "0x");

  // --- USD pricing (new): best-effort dollar equivalents for "You pay",
  // "You receive", the rate line, and the fee breakdown. Native ETH has no
  // Dexscreener entry under our synthetic placeholder address, so we price
  // it via the real WETH entry instead — same underlying asset, same price. ---
  const priceOf = (t: TokenListEntry | null) => (t?.isNative ? wethEntry : t) ?? null;

  // `tokenOut` still holds whatever local project token got auto-selected on
  // mount (see the default-token effect above) even while cross-chain mode
  // is active and tokenOut isn't part of this trade at all — including it
  // here fed that irrelevant token's own (often thin/fresh-launch) pool into
  // the combined Dexscreener lookup below, which is exactly what let WETH's
  // back-derived price come out wildly wrong ("You pay" showing a fixed,
  // implausibly-low $ figure for native ETH regardless of amount).
  const priceTokens = useMemo(() => {
    const list: TokenListEntry[] = [];
    const seen = new Set<string>();
    const candidates = useLifi ? [priceOf(tokenIn)] : [priceOf(tokenIn), priceOf(tokenOut)];
    for (const t of candidates) {
      if (t && !seen.has(t.address.toLowerCase())) {
        seen.add(t.address.toLowerCase());
        list.push(t);
      }
    }
    return list;
  }, [tokenIn, tokenOut, wethEntry, useLifi]);

  const { data: prices } = useTokenPrices(priceTokens);

  const tokenInPrice = priceOf(tokenIn) ? prices?.[priceOf(tokenIn)!.address.toLowerCase()] : undefined;
  const tokenOutPrice = priceOf(tokenOut) ? prices?.[priceOf(tokenOut)!.address.toLowerCase()] : undefined;

  const amountInNum = parsedAmountIn && tokenIn ? Number(formatUnits(parsedAmountIn, tokenIn.decimals)) : 0;

  // On a V4 swap the fee is the launch's own: the 1% LP fee plus its creator tax.
  const feeFraction = v4Launch
    ? (FEE.BASE_BPS + (v4Launch.creator_tax_bps ?? 0)) / 10000
    : feeBps !== undefined ? Number(feeBps) / 10000 : 0;
  const slippageFraction = slippage / 100;

  // Single price anchor for the whole swap, instead of pricing "You pay" and
  // "You receive" independently. Prefer tokenInPrice (almost always WETH/native
  // — deep, reliable liquidity, e.g. Dexscreener's WETH-derived price). If
  // that's unavailable (e.g. swapping FROM a fresh project token INTO ETH),
  // derive it from tokenOutPrice combined with the swap's own on-chain rate —
  // never multiply two unrelated Dexscreener lookups against each other. That
  // mismatch is exactly what let "You receive" show a higher $ value than
  // "You pay": two independently-stale prices with no relationship enforced
  // between them.
  const usdPerTokenIn =
    tokenInPrice ?? (tokenOutPrice && rate ? tokenOutPrice * rate : undefined);

  const rawUsdIn = usdPerTokenIn !== undefined ? amountInNum * usdPerTokenIn : null;

  // Everything below is derived FROM rawUsdIn, not fetched independently — this
  // guarantees usdOut <= usdIn and usdMinOut <= usdOut always hold, since
  // they're all just fee/slippage fractions applied to the same base number.
  const usdIn = !isWrapPair && rawUsdIn !== null ? formatUsd(rawUsdIn) : null;
  const usdOut = !isWrapPair && rawUsdIn !== null && netOut > 0n ? formatUsd(rawUsdIn * (1 - feeFraction)) : null;
  const usdFee = rawUsdIn !== null && platformFeeAmount > 0n ? formatUsd(rawUsdIn * feeFraction) : null;
  const usdMinOut =
    rawUsdIn !== null && minOut > 0n
      ? formatUsd(rawUsdIn * (1 - feeFraction) * (1 - slippageFraction))
      : null;
  const usdTokenIn = usdPerTokenIn !== undefined ? formatUsd(usdPerTokenIn) : null; // anchors the rate line

  // Wrap/unwrap has no independent tokenOut price lookup above (isWrapPair
  // skips usdOut), so compute its single dollar figure directly off WETH.
  const wrapUsd = isWrapPair && wethEntry && prices?.[wethEntry.address.toLowerCase()]
    ? formatUsd(amountInNum * prices[wethEntry.address.toLowerCase()])
    : null;

  // --- Approval flow (new): needed because V2's token-in swap paths pull
  // funds via safeTransferFrom, unlike the old wrap/unwrap flow which never
  // touched an ERC-20 allowance at all. ---
  const routerV2 = chainConfig?.platformFeeRouterV2Address;

  const { data: allowance, refetch: refetchAllowance } = useReadContract({
    address: !isEthIn && tokenIn ? tokenIn.address : undefined,
    abi: erc20Abi,
    functionName: "allowance",
    args: address && routerV2 ? [address, routerV2] : undefined,
    chainId: chainConfig?.chainId,
    query: { enabled: !isEthIn && !isWrapPair && !!tokenIn && !!address && !!routerV2 },
  });

  const needsApproval = !isEthIn && !isWrapPair && parsedAmountIn > 0n && (allowance ?? 0n) < parsedAmountIn;

  // If the wallet is sitting on a different network than this page's chain,
  // wagmi's writeContract (called with an explicit chainId below) rejects
  // the request before it ever reaches the wallet — no popup, no visible
  // error (neither write hook's `error` was being surfaced), which reads
  // as the button silently doing nothing. Detect it up front and offer an
  // explicit switch instead of only failing quietly once contract writes
  // are attempted for non-LI.FI same-chain actions (wrap/approve/swap) —
  // LI.FI cross-chain quotes deliberately span two different chains, so
  // this check only applies to those three.
  //
  // `!useLifi && !lifiQuote.executing` is load-bearing, not decorative:
  // without it, this flipped true the instant LI.FI's own executeRoute()
  // switched the wallet onto the ORIGIN chain (e.g. Arbitrum) mid cross-
  // chain swap — chainConfig.chainId is always this page's Robinhood chain,
  // so from this check's point of view that looked identical to "wrong
  // network" and fired handleSwitchNetwork() below, fighting LI.FI's own
  // in-flight switchChain call for the exact same connector. Two concurrent
  // switchChain calls against one connector is exactly what produced the
  // live "connector (id: 4663) does not match the connection's chain (id:
  // 42161)" wagmi error — confirmed via a targeted investigation, not
  // guessed. lifiQuote.executing is included too so this stays disarmed for
  // the brief window right as a bridge leg lands and the flow drops back to
  // same-chain mode (useLifi flips false slightly before executing does).
  const wrongNetwork = Boolean(
    address && chainConfig && connectedChainId !== undefined && connectedChainId !== chainConfig.chainId && !useLifi && !lifiQuote.executing
  );
  const handleSwitchNetwork = async () => {
    if (!chainConfig) return;
    try {
      await switchChainAsync({ chainId: chainConfig.chainId });
    } catch {
      // User rejected the switch or the wallet doesn't support it — nothing
      // further to do here, they can retry the button.
    }
  };

  // Auto-trigger the switch instead of just waiting for a manual click —
  // this is exactly the moment right after a cross-chain bridge lands and
  // the flow drops into same-chain mode for the second local swap (see
  // stillNeedsSecondHop below), which is what made "asking to change the
  // chain" feel like an extra, confusing step in that flow. Only fires
  // once per mismatch (autoSwitchAttempted guards it) so a user who
  // dismisses/rejects the wallet prompt isn't stuck in a retry loop — the
  // manual button below still works as a fallback.
  const [autoSwitchAttempted, setAutoSwitchAttempted] = useState(false);
  useEffect(() => {
    if (!wrongNetwork) {
      setAutoSwitchAttempted(false);
      return;
    }
    if (autoSwitchAttempted) return;
    setAutoSwitchAttempted(true);
    handleSwitchNetwork();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wrongNetwork]);

  const { writeContract: writeApprove, data: approveHash, isPending: isApproving, error: approveError } = useWriteContract();
  const { isLoading: isApproveConfirming, isSuccess: isApproveSuccess } = useWaitForTransactionReceipt({ hash: approveHash });

  useEffect(() => {
    if (isApproveSuccess) refetchAllowance();
  }, [isApproveSuccess, refetchAllowance]);

  const handleApprove = () => {
    if (!tokenIn || !routerV2 || !chainConfig) return;
    writeApprove({
      address: tokenIn.address,
      abi: erc20Abi,
      functionName: "approve",
      args: [routerV2, parsedAmountIn],
      chainId: chainConfig.chainId,
    });
  };

  const { writeContract, data: hash, isPending, error: swapError } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash });


  // Clears the "step 1 of 2 done, one more to go" state once that second
  // (same-chain) swap actually confirms — otherwise the highlighted button
  // and banner would linger after there's nothing left to confirm.
  useEffect(() => {
    if (isSuccess && awaitingSecondHop) {
      setAwaitingSecondHop(false);
      setBridgeNotice(null);
    }
  }, [isSuccess, hash]);

  // Both balances otherwise only update on their own 5s poll (see
  // useTokenBalance.ts) — force an immediate re-read the moment the tx
  // confirms instead of leaving the receiving side to sit on a stale
  // number for however much of that interval is left. Sender was refetched
  // here too even though it wasn't the one reported stuck, since there's no
  // reason to leave it on the slower path either.
  useEffect(() => {
    if (isSuccess) {
      refetchTokenInBalance();
      refetchTokenOutBalance();
    }
  }, [isSuccess, hash]);

  const handleSwap = () => {
    if (!chainConfig || !tokenIn || !tokenOut || !routerV2 || !route) return;
    // Defense in depth: the button is already disabled for this case, but a
    // disabled button is presentation, not enforcement. Spending the wrong
    // wallet's ETH is unrecoverable, so it gets checked at the point of
    // action too. See lib/secondHopGuard.ts.
    if (!secondHopBlock.ok) return;

    if (isEthIn) {
      if (isMultihop) {
        writeContract({
          address: routerV2, abi: platformFeeRouterV2Abi, functionName: "swapExactETHForTokenMultihop",
          // tokenOut isn't a param here — the contract derives it from the
          // last hop of `path` itself. feeAmountOutMinimum (last arg) is 0n:
          // it only guards the router's own fee-liquidation leg, not user funds.
          args: [route.path, minOut, feeLiquidationPath, 0n],
          value: parsedAmountIn,
          chainId: chainConfig.chainId,
        });
      } else {
        writeContract({
          address: routerV2, abi: platformFeeRouterV2Abi, functionName: "swapExactETHForToken",
          args: [tokenOut.address, route.fees[0], minOut, feeLiquidationPath, 0n],
          value: parsedAmountIn,
          chainId: chainConfig.chainId,
        });
      }
    } else if (tokenOut.isNative) {
      if (isMultihop) {
        writeContract({
          address: routerV2, abi: platformFeeRouterV2Abi, functionName: "swapExactTokenForETHMultihop",
          args: [route.path, tokenIn.address, parsedAmountIn, minOut],
          chainId: chainConfig.chainId,
        });
      } else {
        writeContract({
          address: routerV2, abi: platformFeeRouterV2Abi, functionName: "swapExactTokenForETH",
          args: [tokenIn.address, route.fees[0], parsedAmountIn, minOut],
          chainId: chainConfig.chainId,
        });
      }
    } else {
      // Token -> token always goes through the multihop entrypoint — V2 has
      // no dedicated single-hop token/token function, and exactInput handles
      // a plain 2-address/1-fee path with no gas penalty worth avoiding.
      writeContract({
        address: routerV2, abi: platformFeeRouterV2Abi, functionName: "swapExactTokenForTokenMultihop",
        args: [route.path, tokenIn.address, parsedAmountIn, minOut, feeLiquidationPath, 0n],
        chainId: chainConfig.chainId,
      });
    }
  };

  // A V2 launch trade: against its pair currency one V4 swap, against any other token the V3 leg and the V4 pool
  // in one Universal Router call (planV4Hop), each with the exact-amount Permit2 approvals an ERC-20 input needs
  // (useV2Swap). minOut is the same slippage floor as a V3 swap's, checked on what reaches the wallet.
  const handleV4Swap = async () => {
    if (!tradeSide || !v4Launch || !tokenOut || minOut <= 0n) return;
    setV4Done(null);
    let hash: `0x${string}` | undefined;
    if (v4Side) {
      hash = await v4Swap[v4Side](parsedAmountIn, minOut);
    } else {
      const q = hopQuery.data;
      if (!q || !v2Chain || !hopOther) return;
      const plan = planV4Hop({
        side: tradeSide, key: q.key, token: v4Launch.token_address as Address, pairCurrency: v4Launch.pair_currency as Address,
        weth: v2Chain.weth, other: { address: hopOther.address as Address, isNative: !!hopOther.isNative },
        v3Path: q.v3Path, amountIn: parsedAmountIn, minOut,
      });
      hash = await v4Swap.route(tradeSide, parsedAmountIn, minOut, plan);
    }
    if (hash) {
      setV4Done(`Swap confirmed (${hash.slice(0, 10)}…).`);
      refetchTokenInBalance();
      refetchTokenOutBalance();
    }
  };

  const handleWrap = () => {
    if (!chainConfig || parsedAmountIn === 0n) return;
    if (isWrapping) {
      writeContract({ address: chainConfig.wethAddress, abi: wethAbi, functionName: "deposit", value: parsedAmountIn, chainId: chainConfig.chainId });
    } else {
      writeContract({ address: chainConfig.wethAddress, abi: wethAbi, functionName: "withdraw", args: [parsedAmountIn], chainId: chainConfig.chainId });
    }
  };

  const flipTokens = () => {
    if (fromIsHere && toIsHere) {
      // Pure same-chain flip — unchanged from before the cross-chain rework.
      const nextIn = tokenOut;
      const nextOut = tokenIn;
      setTokenIn(nextIn);
      setTokenOut(nextOut);
      if (isWrapPair) {
        setAmountIn(amountIn);
      } else if (netOut > 0n && tokenOut) {
        setAmountIn(formatInputAmount(netOut, tokenOut.decimals, 8));
      } else {
        setAmountIn("");
      }
      return;
    }

    // At least one side is on LI.FI — swap the two chains, and carry each
    // side's selected token over to its new position (a Robinhood-local
    // token stays in tokenIn/tokenOut, a foreign one stays in
    // ccTokenIn/ccTokenOut). Amounts don't carry over 1:1 across different
    // chains/tokens/decimals, so they're cleared rather than guessed.
    const oldFromChainId = fromChainId;
    const oldToChainId = toChainId;
    const nextTokenIn = toIsHere ? tokenOut : null;
    const nextTokenOut = fromIsHere ? tokenIn : null;
    const nextCcTokenIn = !toIsHere ? ccTokenOut : null;
    const nextCcTokenOut = !fromIsHere ? ccTokenIn : null;

    setFromChainId(oldToChainId);
    setToChainId(oldFromChainId);
    setTokenIn(nextTokenIn);
    setTokenOut(nextTokenOut);
    setCcTokenIn(nextCcTokenIn);
    setCcTokenOut(nextCcTokenOut);
    setAmountIn("");
    setCcAmountIn("");
    lifiQuote.reset();
    setBridgeNotice(null);
    setAwaitingSecondHop(false);
    setSecondHopRecipient(null);
  };

  const fromSideReady = fromIsHere ? !!tokenIn : !!ccTokenIn;
  const toSideReady = toIsHere ? !!tokenOut : !!ccTokenOut;

  const setPercentAmount = (pct: number) => {
    if (!tokenIn || tokenInBalance === 0n) return;
    let amount = (tokenInBalance * BigInt(pct)) / 100n;
    if (pct === 100 && tokenIn.isNative) {
      const buffer = parseUnits(NATIVE_GAS_BUFFER, tokenIn.decimals);
      amount = amount > buffer ? amount - buffer : 0n;
    }
    setAmountIn(formatInputAmount(amount, tokenIn.decimals, 8));
  };

  // Separate instance from the one LifiTokenSelect uses internally for its
  // own "Balance:" line — that component doesn't expose its balances back
  // up, and this is the only way the page itself can size 10/25/50/MAX
  // against the actual cross-chain "You pay" token's balance.
  const { balances: ccFromBalances } = useLifiTokenList(fromChainId, crossChainFromAddress, ccTokenIn);
  const ccTokenInBalance = ccTokenIn ? ccFromBalances[balanceKey(ccTokenIn.address)] ?? 0n : 0n;

  // --- Second-leg safety (see lib/secondHopGuard.ts) ---
  // On a two-transaction cross-chain route, leg 1 bridges into native ETH at
  // `secondHopRecipient` and leg 2 swaps that ETH locally. Leg 2 is signed by
  // whatever wallet is connected NOW, so without this it could spend a
  // different wallet's own ETH while the bridged funds sat untouched. The
  // balance half only applies while the input really is the bridged native
  // ETH — if the user has since switched the "You pay" token, parsedAmountIn
  // no longer denominates ETH and comparing it to an ETH balance is meaningless.
  const { data: nativeBalance } = useBalance({
    address,
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(address && chainConfig && secondHopRecipient) },
  });
  const secondHopBlock = checkSecondHop(
    secondHopRecipient,
    address,
    tokenIn?.isNative ? parsedAmountIn : 0n,
    nativeBalance?.value ?? 0n
  );
  const secondHopMessage = describeSecondHopBlock(secondHopBlock);
  const setCcPercentAmount = (pct: number) => {
    if (!ccTokenIn || ccTokenInBalance === 0n) return;
    let amount = (ccTokenInBalance * BigInt(pct)) / 100n;
    // Same reservation as the same-chain MAX handler above (setPercentAmount)
    // — without it, a 100% MAX on a native token here (e.g. ETH on Arbitrum
    // as the bridge's origin chain) left nothing for the origin-chain leg's
    // own gas, and the swap would fail to even broadcast.
    //
    // @lifi/types' Token has no `isNative` field (unlike our own local
    // TokenListItem) — LI.FI represents an EVM chain's native token via the
    // zero address instead, so that's what's checked here. Only scoped to
    // EVM: Solana/Sui have entirely different fee models this buffer
    // wasn't designed for, and ccTokenIn can be either depending on
    // fromChainId's chain type.
    const isEvmNative = ccTokenIn.address === "0x0000000000000000000000000000000000000000";
    if (pct === 100 && isEvmNative) {
      const buffer = parseUnits(NATIVE_GAS_BUFFER, ccTokenIn.decimals);
      amount = amount > buffer ? amount - buffer : 0n;
    }
    setCcAmountIn(formatInputAmount(amount, ccTokenIn.decimals, 8));
    lifiQuote.reset();
  };

  const routeLabel = useMemo(() => {
    if (!route || route.hops.length <= 2) return null;
    return route.hops
      .map((h) => tokenList.find((t) => t.address.toLowerCase() === h.toLowerCase())?.symbol ?? `${h.slice(0, 6)}…`)
      .join(" → ");
  }, [route, tokenList]);

  if (!chainConfig) return null;

  return (
    <PageChrome>
      {/* Always present but inert outside a real Telegram launch — the
          script just defines window.Telegram.WebApp with an empty initData,
          which useTelegramWebApp() checks for. Safe/no-op on every other
          page this component's swap route isn't used from. */}
      {/* afterInteractive, not beforeInteractive — the SDK mutates
          document.documentElement's inline style (--tg-viewport-height CSS
          vars) as soon as it runs, and beforeInteractive ran it early enough
          to land before hydration finished, so the server-rendered <html>
          (no such attribute) mismatched the client's mid-hydration DOM.
          afterInteractive defers it until after hydration completes. */}
      <Script src="https://telegram.org/js/telegram-web-app.js" strategy="afterInteractive" />
      {!isTelegram && <Nav activeChainSlug={chainConfig.slug} />}
      <main className={`max-w-3xl mx-auto px-4 pb-16 space-y-4 ${isTelegram ? "pt-4" : "pt-28"}`}>
        {/* Nav is hidden entirely inside a Telegram Mini App (see below),
            which is otherwise the ONLY place Connect lives on this page. */}
        {isTelegram && (
          <div className="flex justify-end">
            <ConnectWalletButton size="sm" showNetworkSelector />
          </div>
        )}

        {!isTelegram && (
          <div className="text-center mb-2">
            <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Trade instantly</div>
            <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">
              {isWrapPair ? (isWrapping ? "Wrap" : "Unwrap") : "Swap"}
            </h1>
            <p className="text-muted text-sm mt-2">
              Best route across every pool, wrap/unwrap and multi-hop handled automatically.
            </p>
          </div>
        )}

        {!isTelegram && <AdBanner chainId={chainConfig.chainId} />}

        <div className="flex justify-center gap-2">
          <button
            onClick={() => setTab("swap")}
            className={`px-4 py-1.5 rounded-full text-sm font-bold border transition-colors ${
              tab === "swap" ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted hover:border-silver/50"
            }`}
          >
            Swap
          </button>
          <button
            onClick={() => setTab("buy")}
            className={`px-4 py-1.5 rounded-full text-sm font-bold border transition-colors ${
              tab === "buy" ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted hover:border-silver/50"
            }`}
          >
            Buy with card
          </button>
        </div>

        {pendingResumeRoute && (
          <div className="rounded-panel border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
            <p className="text-sm text-amber-300">
              You have an unfinished cross-chain swap from a previous session
              ({pendingResumeRoute.fromToken.symbol} → {pendingResumeRoute.toToken.symbol}).
            </p>
            <CrossChainProgress route={pendingResumeRoute} />
            {lifiQuote.error && <p className="text-sm text-red-400">{lifiQuote.error}</p>}
            <div className="flex gap-2">
              <Button variant="ignite" onClick={handleResumeSwap} disabled={lifiQuote.executing}>
                {lifiQuote.executing ? ccStatusText || "Resuming..." : "Resume swap"}
              </Button>
              <Button variant="ghost" onClick={handleDismissPendingRoute} disabled={lifiQuote.executing}>
                Dismiss
              </Button>
            </div>
          </div>
        )}

        {tab === "buy" ? (
          <MoonPayBuyPanel onContinueToSwap={handleContinueToSwapFromBuy} />
        ) : (
        <>
        {!useLifi && ((!isWrapPair && chartPoolAddress) || slot0) ? (
          <div className="rounded-panel border border-line bg-grad-panel p-6 space-y-4">
            <PriceChart
              poolAddress={!isWrapPair ? chartPoolAddress : undefined}
              projectTokenIsToken0={chartProjectTokenIsToken0}
              projectTokenAddress={projectToken?.address}
              chainSlug={chainConfig.slug}
            />
            {slot0 && (
              <div className="grid grid-cols-2 gap-3 mt-3 text-sm border-t border-line pt-3">
                <div><span className="text-muted">Current tick</span><div className="font-mono text-cream">{slot0[1]}</div></div>
                <div><span className="text-muted">Fee tier</span><div className="font-mono text-cream">{(activeFee / 10000).toFixed(2)}%</div></div>
              </div>
            )}
          </div>
        ) : null}

        <div className="rounded-panel border border-line bg-grad-panel p-6 space-y-4">
          <div className="flex justify-between items-center">
            <span className="text-xs text-muted">From</span>
            <ChainSelect
              chains={fromChainOptions}
              value={lifiChains.find((c) => c.id === fromChainId)}
              onSelect={(c) => {
                setFromChainId(c.id);
                setCcTokenIn(null);
                lifiQuote.reset();
                setBridgeNotice(null);
                setAwaitingSecondHop(false);
                setSecondHopRecipient(null);
                setCcAmountIn("");
              }}
            />
          </div>

          {renderWalletRow("From", fromChainId)}

          {!fromIsHere ? (
            <div className="border border-line rounded-xl p-3 mb-3 bg-bg/60">
              <div className="flex justify-between items-center mb-2">
                <span className="text-xs text-muted">You pay</span>
                <LifiTokenSelect
                  chainId={fromChainId}
                  value={ccTokenIn}
                  walletAddress={crossChainFromAddress}
                  onSelect={(t) => {
                    setCcTokenIn(t);
                    lifiQuote.reset();
                  }}
                />
              </div>
              <input
                className="w-full bg-transparent text-2xl outline-none font-mono"
                placeholder="0.0"
                value={ccAmountIn}
                onChange={(e) => {
                  setCcAmountIn(e.target.value);
                  lifiQuote.reset();
                }}
              />
              {crossChainFromAddress && (
                <div className="flex gap-2 mt-2">
                  {[10, 25, 50].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => setCcPercentAmount(pct)}
                      disabled={!ccTokenIn || ccTokenInBalance === 0n}
                      className="text-xs px-2 py-1 rounded-md border border-line text-muted hover:border-silver hover:text-chrome disabled:opacity-40"
                    >
                      {pct}%
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setCcPercentAmount(100)}
                    disabled={!ccTokenIn || ccTokenInBalance === 0n}
                    className="text-xs px-2 py-1 rounded-md border border-line text-muted hover:border-silver hover:text-chrome disabled:opacity-40"
                  >
                    MAX
                  </button>
                </div>
              )}
              {!crossChainFromAddress && (
                isSolanaSource ? (
                  // RainbowKit's Connect button (in Nav) only ever manages the
                  // EVM wallet — it has no idea Solana exists, so it can't be
                  // reused here. The Solana wallet-adapter's own modal (Phantom/
                  // Solflare, WalletConnect, already mounted app-wide via
                  // WalletModalProvider in providers.tsx) is what actually
                  // needs opening instead.
                  <button
                    type="button"
                    onClick={() => setSolanaModalVisible(true)}
                    className="text-xs text-amber-400 hover:text-amber-300 underline mt-2"
                  >
                    Connect a Solana wallet to continue.
                  </button>
                ) : isSuiSource ? (
                  isTelegram ? (
                    <p className="text-xs text-muted mt-2">Sui isn't available inside Telegram — open this in a browser to use it.</p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => suiWallet.wallets[0] && suiWallet.connect(suiWallet.wallets[0].name)}
                      disabled={suiWallet.connecting || suiWallet.wallets.length === 0}
                      className="text-xs text-amber-400 hover:text-amber-300 underline mt-2 disabled:opacity-60"
                    >
                      {suiWallet.wallets.length === 0
                        ? "No Sui-compatible wallet detected (try Phantom)."
                        : suiWallet.connecting
                        ? "Connecting..."
                        : "Connect a Sui wallet to continue."}
                    </button>
                  )
                ) : (
                  <p className="text-xs text-amber-400 mt-2">Connect your wallet to continue.</p>
                )
              )}
              {lifiQuote.amountTooLow && (
                // LI.FI has no static per-token/chain minimum to look up ahead
                // of time (see useLifiQuote.ts's looksLikeAmountTooLow) — this
                // only fires once an actual quote attempt fails in a way that
                // looks like the amount itself was the problem.
                <p className="text-xs text-amber-400 mt-2">
                  This amount looks too small for LI.FI to find a route on this token/chain — try increasing it.
                </p>
              )}
            </div>
          ) : (
            <div className="border border-line rounded-xl p-3 mb-3 bg-bg/60">
              <div className="flex justify-between items-center mb-2">
                <span className="text-xs text-muted">You pay</span>
                <TokenSelector chain={chainConfig} value={tokenIn} onSelect={setTokenIn} />
              </div>
              <input
                className="w-full bg-transparent text-2xl outline-none font-mono"
                placeholder="0.0"
                value={amountIn}
                onChange={(e) => setAmountIn(e.target.value)}
              />
              {(usdIn || wrapUsd) && (
                <div className="text-xs text-muted mt-1">{isWrapPair ? wrapUsd : usdIn}</div>
              )}
              <div className="flex gap-2 mt-2">
                {[10, 25, 50].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setPercentAmount(pct)}
                    disabled={!tokenIn || tokenInBalance === 0n}
                    className="text-xs px-2 py-1 rounded-md border border-line text-muted hover:border-silver hover:text-chrome disabled:opacity-40"
                  >
                    {pct}%
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setPercentAmount(100)}
                  disabled={!tokenIn || tokenInBalance === 0n}
                  className="text-xs px-2 py-1 rounded-md border border-line text-muted hover:border-silver hover:text-chrome disabled:opacity-40"
                >
                  MAX
                </button>
              </div>
              {useLifi && lifiQuote.amountTooLow && (
                <p className="text-xs text-amber-400 mt-2">
                  This amount looks too small for LI.FI to find a route on this token/chain — try increasing it.
                </p>
              )}
            </div>
          )}

          <div className="flex justify-center -my-2 relative z-10">
            <button
              type="button"
              onClick={flipTokens}
              disabled={!fromSideReady || !toSideReady}
              className="bg-bg border border-line rounded-full p-2 hover:border-silver hover:rotate-180 transition-transform disabled:opacity-40"
              aria-label="Flip tokens"
            >
              <ArrowUpDown size={16} />
            </button>
          </div>

          <div className="flex justify-between items-center">
            <span className="text-xs text-muted">To</span>
            <ChainSelect
              chains={toChainOptions}
              value={lifiChains.find((c) => c.id === toChainId)}
              onSelect={(c) => {
                setToChainId(c.id);
                setCcTokenOut(null);
                lifiQuote.reset();
                setBridgeNotice(null);
                setAwaitingSecondHop(false);
                setSecondHopRecipient(null);
              }}
            />
          </div>

          {renderWalletRow("To", toChainId)}

          <div className="border border-line rounded-xl p-3 mb-3 bg-bg/60">
            <div className="flex justify-between items-center mb-2">
              <span className="text-xs text-muted">You receive</span>
              {toIsHere ? (
                <TokenSelector chain={chainConfig} value={tokenOut} onSelect={setTokenOut} />
              ) : (
                <LifiTokenSelect
                  chainId={toChainId}
                  value={ccTokenOut}
                  walletAddress={crossChainToAddress}
                  onSelect={(t) => {
                    setCcTokenOut(t);
                    lifiQuote.reset();
                  }}
                />
              )}
            </div>
            <div className="text-2xl text-muted font-mono">
              {!toIsHere
                ? lifiQuote.quote && ccTokenOut
                  ? formatTokenAmount(BigInt(lifiQuote.quote.estimate.toAmount), ccTokenOut.decimals, 6)
                  : "0.0"
                : useLifi
                ? lifiQuote.quote
                  ? tokenOut?.isNative
                    ? formatTokenAmount(crossChainEthAmount, 18, 6)
                    : secondHopRoute
                    ? formatTokenAmount(secondHopRoute.amountOut, tokenOut?.decimals ?? 18, 6)
                    : isRoutingSecondHop
                    ? "…"
                    : "0.0"
                  : "0.0"
                : isWrapPair
                ? (amountIn || "0.0")
                : (netOut > 0n ? formatTokenAmount(netOut, tokenOut?.decimals ?? 18, 6) : "0.0")}
            </div>
            {toIsHere && useLifi && lifiQuote.quote && (
              <div className="text-xs text-muted mt-1">
                {tokenOut?.isNative
                  ? "ETH"
                  : secondHopRoute
                  ? `via ≈${formatTokenAmount(crossChainEthAmount, 18, 5)} ETH — continue below to complete the swap into ${tokenOut?.symbol ?? "your token"}`
                  : isRoutingSecondHop
                  ? "Finding a route from ETH to your token…"
                  : `No on-chain route from ETH to ${tokenOut?.symbol ?? "this token"} yet — the bridge will still land as ETH.`}
              </div>
            )}
            {!useLifi && (usdOut || wrapUsd) && (
              <div className="text-xs text-muted mt-1">{isWrapPair ? wrapUsd : usdOut}</div>
            )}
          </div>

          {!isWrapPair && <div className="mb-4"><SlippageSettings slippage={slippage} setSlippage={setSlippage} /></div>}

          {!localRouting && chainConfig && (
            <p className="text-xs text-muted mb-4">
              Swaps on {chainConfig.name} are routed by LI.FI. Tokens launched on Ignition X trade on their own token page.
            </p>
          )}

          {useLifi && lifiQuote.quote && (
            <div className="text-xs text-muted mb-4 space-y-0.5">
              <div>Route: {lifiQuote.quote.toolDetails?.name ?? lifiQuote.quote.tool}</div>
              <div>Estimated time: ~{lifiQuote.quote.estimate.executionDuration}s</div>
              <div>Includes the platform's 0.25% fee.</div>
            </div>
          )}

          {useLifi && lifiQuote.quote && (lifiQuote.requiresChainSwitch || needsSecondHop) && (
            <p className="text-xs text-amber-400 mb-4">
              {needsSecondHop
                ? `This will take 2 separate confirmations: first the bridge to ETH${toIsHere ? ` on ${chainConfig?.name}` : ""}, then a second swap from that ETH into ${tokenOut?.symbol ?? "your token"} — you'll be prompted for each one separately.`
                : "This route needs two separate confirmations — one to send from the source chain, and another on the destination chain once it arrives."}
            </p>
          )}

          {useLifi && lifiQuote.error && (
            <p className="text-sm text-red-400 mb-4">{lifiQuote.error}</p>
          )}

          {useLifi && lifiQuote.route && <CrossChainProgress route={lifiQuote.route} />}

          {bridgeWarning && (
            <div role="alert" className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/40 rounded-lg p-3 mb-4">
              <p className="font-bold">{bridgeWarning.text}</p>
              {bridgeWarning.link && (
                <a href={bridgeWarning.link} target="_blank" rel="noreferrer" className="inline-block mt-2 text-xs underline text-amber-200">
                  See exactly what happened on LI.FI&apos;s explorer
                </a>
              )}
            </div>
          )}

          {bridgeNotice && (
            <p className="text-sm text-green-lite mb-4 font-bold">
              {awaitingSecondHop ? "✓ Step 1 of 2 done — " : "✓ "}
              {bridgeNotice}
            </p>
          )}

          {!useLifi && routeLabel && (
            <p className="text-xs text-ignite mb-2">Route: {routeLabel}</p>
          )}

          {!useLifi && rate !== null && tokenIn && tokenOut && (
            <p className="text-xs text-muted mb-2">
              1 {tokenIn.symbol} ≈ {formatNumber(rate, 6)} {tokenOut.symbol}
              {usdTokenIn && ` (≈ ${usdTokenIn})`}
            </p>
          )}

          {isWrapPair && (
            <p className="text-xs text-muted mb-2">
              1:1 conversion, no slippage, no platform fee — this calls the WETH contract directly.
            </p>
          )}

          {v4Launch && grossOut > 0n && (
            <div className="text-xs text-muted mb-4 space-y-0.5">
              <div>
                Fees included in the quote: {bpsToPercent(FEE.BASE_BPS)} LP fee
                {(v4Launch.creator_tax_bps ?? 0) > 0 && ` + ${bpsToPercent(v4Launch.creator_tax_bps ?? 0)} creator tax`}.{" "}
                {v4Side ? "Uniswap V4 pool." : `Routed through ${v4Launch.pair_symbol ?? "its pair currency"}: a Uniswap V3 pool, then its V4 pool, in one transaction.`}
              </div>
              <div>
                Min received: {formatTokenAmount(minOut, tokenOut?.decimals ?? 18, 6)} {tokenOut?.symbol}
                {usdMinOut && ` (${usdMinOut})`}
              </div>
            </div>
          )}

          {v4Launch && trade.snipeBps > 0 && (
            <p className="text-xs text-down font-bold mb-3">
              A snipe tax of {trade.snipeBps / 100}% applies in {v4Launch.symbol}&apos;s first seconds. Wait a moment, or buy on its token page.
            </p>
          )}

          {v4Launch && trade.error && parsedAmountIn > 0n && !trade.isFetching && (
            <p className="text-sm text-red-400 mb-4">Could not quote {v4Launch.symbol}: {trade.error.message.split("\n")[0]}</p>
          )}

          {!useLifi && !isWrapPair && !v4Launch && feeBps !== undefined && grossOut > 0n && (
            <div className="text-xs text-muted mb-4 space-y-0.5">
              <div>
                Platform fee ({(Number(feeBps) / 100).toFixed(2)}%): {formatTokenAmount(platformFeeAmount, tokenOut?.decimals ?? 18, 6)} {tokenOut?.symbol}
                {usdFee && ` (${usdFee})`}
              </div>
              <div>
                Min received: {formatTokenAmount(minOut, tokenOut?.decimals ?? 18, 6)} {tokenOut?.symbol}
                {usdMinOut && ` (${usdMinOut})`}
              </div>
            </div>
          )}

          {v2Launch && !v4Launch && !(hopSide && !hopNoRoute) && chainConfig && (
            <div className="rounded-xl border border-ignite/40 bg-ignite/[0.06] p-3 mb-4 text-sm text-cream/90 leading-relaxed">
              <b className="text-ignite">{v2Launch.symbol}</b> trades in a Uniswap V4 pool against{" "}
              <b>{v2PairEntry?.symbol ?? v2Launch.pair_symbol ?? "its pair currency"}</b>. Pick that as the other token to swap it here.
              {v2PairEntry && (
                <button
                  type="button"
                  onClick={() => {
                    const launchIsOut = tokenOut?.address.toLowerCase() === v2Launch.token_address.toLowerCase();
                    if (launchIsOut) setTokenIn(v2PairEntry);
                    else setTokenOut(v2PairEntry);
                  }}
                  className="mt-2 block px-3 py-1 rounded-full text-xs font-bold border border-ignite/60 text-ignite hover:bg-ignite/[0.1] transition-colors"
                >
                  Use {v2PairEntry.symbol}
                </button>
              )}
            </div>
          )}

          {!useLifi && !isWrapPair && !hasRoute && !isRouting && tokenIn && tokenOut && !v2Launch && !v2LookupPending && (
            <p className="text-sm text-red-400 mb-4">No route found for this pair — no direct pool and no multi-hop path via WETH/USDG.</p>
          )}

          {useLifi && isSolanaDest && !crossChainToAddress && (
            <button
              type="button"
              onClick={() => setSolanaModalVisible(true)}
              className="text-xs text-amber-400 hover:text-amber-300 underline mb-2 block"
            >
              This destination needs a connected Solana wallet too — connect one to continue.
            </button>
          )}

          {useLifi && isSuiDest && !crossChainToAddress && (
            isTelegram ? (
              <p className="text-xs text-muted mb-2">Sui isn't available inside Telegram — open this in a browser to use it.</p>
            ) : (
              <button
                type="button"
                onClick={() => suiWallet.wallets[0] && suiWallet.connect(suiWallet.wallets[0].name)}
                disabled={suiWallet.connecting || suiWallet.wallets.length === 0}
                className="text-xs text-amber-400 hover:text-amber-300 underline mb-2 block disabled:opacity-60"
              >
                {suiWallet.wallets.length === 0
                  ? "This destination needs a Sui-compatible wallet (try Phantom) — none detected."
                  : suiWallet.connecting
                  ? "Connecting..."
                  : "This destination needs a connected Sui wallet too — connect one to continue."}
              </button>
            )
          )}

          {useLifi ? (
            !lifiQuote.quote ? (
              <Button
                onClick={handleGetCrossChainQuote}
                disabled={
                  lifiQuote.loading ||
                  !crossChainFromAddress ||
                  !crossChainToAddress ||
                  (fromIsHere ? parsedAmountIn === 0n : ccParsedAmountIn === 0n) ||
                  (toIsHere ? false : !ccTokenOut)
                }
              >
                {lifiQuote.loading ? "Fetching quote..." : "Get cross-chain quote"}
              </Button>
            ) : quoteWalletStale ? (
              // The connected sender wallet changed since this quote was
              // fetched — executing it now would sign with a different
              // wallet than the one the route was actually built for (the
              // "wallet signing is not the same" bug). Force a fresh quote
              // instead of letting Swap run against the stale one.
              <div>
                <Button onClick={handleGetCrossChainQuote} disabled={lifiQuote.loading}>
                  {lifiQuote.loading ? "Refreshing quote..." : "Wallet changed — refresh quote"}
                </Button>
                <p className="text-xs text-amber-400 mt-2 text-center">
                  Your connected sender wallet changed since this quote was fetched.
                </p>
              </div>
            ) : (
              <Button variant="ignite" onClick={handleCrossChainSwap} disabled={lifiQuote.executing || lifiQuote.loading}>
                {lifiQuote.executing ? ccStatusText || "Swapping..." : lifiQuote.loading ? "Refreshing quote..." : "Swap"}
              </Button>
            )
          ) : v2Launch && !v4Launch && !(hopSide && !hopNoRoute) && chainConfig ? (
            <Button variant="ignite" href={tokenHref(chainConfig.slug, v2Launch.token_address, subdomain)}>
              Trade on its token page
            </Button>
          ) : wrongNetwork ? (
            <div>
              <Button onClick={handleSwitchNetwork} disabled={isSwitchingChain}>
                {isSwitchingChain ? "Switching..." : `Switch to ${chainConfig?.name}`}
              </Button>
              <p className="text-sm text-muted mt-2">
                {isSwitchingChain
                  ? "Confirm the network switch in your wallet…"
                  : "Your wallet is on a different network — we already asked it to switch, confirm the prompt or click above to retry."}
              </p>
            </div>
          ) : v4Launch ? (
            <div>
              <Button
                variant="ignite"
                onClick={handleV4Swap}
                disabled={parsedAmountIn === 0n || trade.isFetching || !trade.amountOut || minOut <= 0n || trade.snipeBps > 0 || v4Swap.isPending}
              >
                {v4Swap.isPending ? `${v4Swap.step ?? "Swapping"}…` : trade.isFetching && parsedAmountIn > 0n ? "Quoting…" : "Swap"}
              </Button>
              {v4Swap.error && <p className="text-sm text-red-400 mt-2">{v4Swap.error}</p>}
              {v4Done && <p className="text-green-lite text-sm mt-3">{v4Done}</p>}
            </div>
          ) : isWrapPair ? (
            <Button onClick={handleWrap} disabled={parsedAmountIn === 0n || isPending || isConfirming}>
              {isPending || isConfirming ? "Processing..." : isWrapping ? "Wrap ETH" : "Unwrap WETH"}
            </Button>
          ) : needsApproval ? (
            <div>
              <Button onClick={handleApprove} disabled={isApproving || isApproveConfirming}>
                {isApproving || isApproveConfirming ? "Approving..." : `Approve ${tokenIn?.symbol}`}
              </Button>
              {approveError && <p className="text-sm text-red-400 mt-2">{approveError.message}</p>}
            </div>
          ) : (
            <div>
              {/* A blocked second leg is a fund-safety stop, not a nudge — it
                  replaces the "confirm this" prompt entirely rather than
                  sitting alongside it. */}
              {secondHopMessage ? (
                <p className="text-xs text-red-400 font-bold mb-2 text-center">⚠ {secondHopMessage}</p>
              ) : (
                awaitingSecondHop &&
                !isPending &&
                !isConfirming && (
                  <p className="text-xs text-amber-400 font-bold mb-2 text-center animate-pulse">
                    ⚠ Action required — confirm this second transaction to finish your swap
                  </p>
                )
              )}
              <div className={awaitingSecondHop && !secondHopMessage && !isPending && !isConfirming ? "rounded-full ring-2 ring-amber-400 animate-pulse" : ""}>
                <Button variant="ignite" onClick={handleSwap} disabled={!hasRoute || parsedAmountIn === 0n || isPending || isConfirming || !secondHopBlock.ok}>
                  {isPending || isConfirming ? "Swapping..." : awaitingSecondHop ? "Confirm swap 2 of 2" : "Swap"}
                </Button>
              </div>
              {swapError && <p className="text-sm text-red-400 mt-2">{swapError.message}</p>}
            </div>
          )}

          {!useLifi && isSuccess && <p className="text-green-lite text-sm mt-3">{isWrapPair ? (isWrapping ? "Wrap" : "Unwrap") : "Swap"} confirmed.</p>}
        </div>
        </>
        )}
      </main>
    </PageChrome>
  );
}
