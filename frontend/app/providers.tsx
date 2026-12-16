"use client";

import { useMemo, useState, useCallback, useEffect } from "react";
import { X } from "lucide-react";
import type { WalletError } from "@solana/wallet-adapter-base";
import { WagmiProvider, createConfig, createStorage, fallback, http } from "wagmi";
import {
  mainnet as ethereumMainnet,
  arbitrum,
  base,
  optimism,
  polygon,
  bsc,
  avalanche,
  linea,
  monad,
  hyperEvm,
} from "viem/chains";
import { defineChain } from "viem";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RainbowKitProvider, getDefaultConfig } from "@rainbow-me/rainbowkit";
import { metaMaskWallet, trustWallet, phantomWallet, walletConnectWallet } from "@rainbow-me/rainbowkit/wallets";
import { robinhoodWallet } from "@/lib/robinhoodWalletConnector";
import "@rainbow-me/rainbowkit/styles.css";
import { ConnectionProvider, WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { solanaRpcEndpoint, SOLANA_WS_ENDPOINT } from "@/lib/solanaRpc";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { WalletAdapterNetwork } from "@solana/wallet-adapter-base";
import { WalletConnectWalletAdapter } from "@walletconnect/solana-adapter";
import "@solana/wallet-adapter-react-ui/styles.css";
import { getChainConfig, toViemChain } from "@/config/chains";
import { browserRpcUrls } from "@/lib/evmRpcProxy";
import { liveChains } from "@/lib/chainRegistry";
import { rhWalletTheme } from "@/config/walletTheme";
import { setConnectedSolanaWalletName } from "@/lib/lifiSolanaWallet";
import { SuiWalletProvider } from "@/lib/suiWallet";
import { WC_METADATA } from "@/lib/walletConnectMeta";

// Every feature (swap, stake, create, ...) lives on its own subdomain
// (swap.ignition-x.com, stake.ignition-x.com, ...) via middleware.ts's
// redirects, which makes each one a separate browser origin. wagmi's default
// storage is window.localStorage, which browsers partition per-origin — so a
// wallet connected on one subdomain looked "disconnected" on every other one.
// Cookies scoped to the parent domain (.ignition-x.com) are shared across
// all subdomains, so we use those instead — falling back to an unscoped
// cookie (defaults to the current host) for local dev, since a cookie's
// domain attribute must match the current host or a parent of it.
function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function cookieDomainAttr(): string {
  if (typeof window === "undefined") return "";
  return window.location.hostname.endsWith("ignition-x.com") ? "; domain=.ignition-x.com" : "";
}

const crossSubdomainCookieStorage = {
  getItem: (name: string) => readCookie(name),
  setItem: (name: string, value: string) => {
    if (typeof document === "undefined") return;
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; SameSite=Lax${cookieDomainAttr()}`;
  },
  removeItem: (name: string) => {
    if (typeof document === "undefined") return;
    document.cookie = `${name}=; path=/; max-age=0${cookieDomainAttr()}`;
  },
};

// wagmi can only switchChain()/addEthereumChain() to a chain that's actually
// in this config — the bridge lets a user pick any of these as the ORIGIN
// chain (external -> Robinhood direction), so they all have to be registered
// here too, not just the two chains this app itself runs on. Without this,
// switching to e.g. Arbitrum as bridge origin fails with a generic "An error
// occurred when attempting to switch chain" since wagmi has no chain
// metadata/RPC to build the request from.
// Kinetiq's Elysium (Hyperliquid's L2, gas in HYPE). Not in viem's list: its `elysiumTestnet` is an unrelated older
// chain (ids 1338/1339), so this one is defined here. Chain id read from its RPC (eth_chainId 0x1863d).
const elysium = defineChain({
  id: 99901,
  name: "Elysium",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.elysium.kinetiq.xyz"] } },
  blockExplorers: { default: { name: "Elysium Explorer", url: "https://elysium.kinetiq.xyz/explorer" } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});
// Circle's Arc (gas in USDC, 18 decimals as the native balance). viem's `arc` has no RPC or explorer, so it is defined
// here; chain id read from its RPC (eth_chainId 0x13b2), the explorer is the one Uniswap's Arc deployment links to.
const arcMainnet = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.arc.io"] } },
  blockExplorers: { default: { name: "Arc Explorer", url: "https://explorer.arc.io" } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});
// HyperEVM and Elysium: where HYPE lives, so a user can bridge into and out of Elysium from the swap page. Arc: swap and
// bridge only for now (no launchpad there yet).
const BRIDGE_EXTERNAL_CHAINS = [ethereumMainnet, arbitrum, base, optimism, polygon, bsc, avalanche, linea, monad, hyperEvm, elysium, arcMainnet];

// The chains the app itself runs on: every live mainnet in the registry (config/chains/registry.json), so a chain
// that goes live is offered to wallets without touching this file. The testnet is excluded from the wallet's network
// switcher/dropdown — it stays in the registry (and reachable via its own route) for internal testing, it just isn't
// offered as a network choice to regular users' wallets. Coming-soon chains are not here: nothing can be switched to
// or written on a chain that has no contracts yet (the ones the bridge can reach are in the list above).
const appChains = liveChains()
  .filter((c) => !c.isTestnet)
  .flatMap((c) => {
    const config = getChainConfig(c.slug);
    return config ? [toViemChain(config)] : [];
  });

// One entry per chain id: an app chain wins over the same chain in the bridge list (it carries the explorer and the
// registry's RPC), so a chain that is both live and a bridge origin is registered once.
const walletChains = [...appChains, ...BRIDGE_EXTERNAL_CHAINS.filter((b) => !appChains.some((a) => a.id === b.id))];

// Telegram's in-app browser can't reach a real browser extension (MetaMask,
// Trust Wallet, Phantom's EVM connector all rely on `window.ethereum` being
// injected by an extension that simply isn't there inside Telegram's
// WebView) — WalletConnect's deep-link/QR flow is the only thing that
// actually works there, which is why an earlier pass made it the only
// option. That regressed the normal web app too, where those extensions
// (and RainbowKit's own picker) work fine and are what most users expect.
// Telegram launches a Mini App with `tgWebAppData` in the URL hash
// synchronously, before any script (including telegram-web-app.js, loaded
// afterInteractive in swap/page.tsx) has had a chance to run — checking the
// hash directly here means this module-scope config can still tell
// Telegram apart from a normal tab despite running before that script does.
function isTelegramMiniApp(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.hash.includes("tgWebAppData");
}

// A chain's public RPC first, then (where there is one) this site's own /api/rpc/evm route when that fails: the RPC
// refused, or the visitor's network blocks the chain's domain, which used to leave every on-chain read on the page
// empty. A call that reverted is an answer, not a failure, and is not sent twice.
function appTransport(chainId: number, publicUrl: string) {
  const urls = browserRpcUrls(chainId, publicUrl, typeof window === "undefined" ? undefined : window.location.origin);
  return urls.length === 1 ? http(publicUrl) : fallback(urls.map((u) => http(u)));
}

export const wagmiConfig = getDefaultConfig({
  appName: "Ignition X",
  projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "",
  wallets: isTelegramMiniApp()
    ? [{ groupName: "Wallet", wallets: [walletConnectWallet] }]
    : [
        // Robinhood Wallet first — it's the flagship wallet for the chain
        // Ignition X itself runs on. See lib/robinhoodWalletConnector.ts
        // for why this is a branded WalletConnect shortcut, not a separate
        // integration.
        { groupName: "Popular", wallets: [robinhoodWallet, metaMaskWallet, trustWallet, phantomWallet] },
        { groupName: "Other", wallets: [walletConnectWallet] },
      ],
  chains: walletChains as any,
  transports: {
    ...Object.fromEntries(walletChains.map((c) => [c.id, appChains.some((a) => a.id === c.id) ? appTransport(c.id, c.rpcUrls.default.http[0]) : http()])),
    // Override mainnet specifically: RainbowKit/wagmi resolve ENS name/avatar
    // lookups via mainnet regardless of the dApp's active chain, on every
    // page load. With no explicit URL, http() falls back to viem's built-in
    // default for chain id 1 (https://eth.merkle.io), which doesn't return
    // CORS headers for browser-origin requests — every single page hit that
    // console error. publicnode's endpoint allows browser CORS.
    [ethereumMainnet.id]: http("https://ethereum-rpc.publicnode.com"),
  },
  storage: createStorage({ storage: crossSubdomainCookieStorage, key: "ignitionx.wallet" }),
});

const queryClient = new QueryClient();

// Solana JSON-RPC goes through this site's /api/rpc/solana proxy, which holds the paid RPC's key server-side
// (lib/solanaRpc.ts); subscriptions use the public websocket.
const SOLANA_RPC_ENDPOINT = solanaRpcEndpoint();
const SOLANA_CONNECTION_CONFIG = { commitment: "confirmed" as const, wsEndpoint: SOLANA_WS_ENDPOINT };

// Some wallet-standard registration noise (e.g. a duplicate/legacy adapter
// entry racing the real one) can fire onError even on a connection that goes
// on to succeed a moment later — this needs to be inside WalletModalProvider
// to read `connected`, so it can't just live in Providers alongside the
// error state itself.
// lib/lifi.ts's SolanaProvider resolves the Wallet Standard wallet by name
// at execution time (adapter-react's Adapter object isn't the same shape
// LI.FI expects) — this keeps that name in sync with whatever's connected.
function LifiSolanaWalletSync() {
  const { wallet, connected } = useWallet();

  useEffect(() => {
    setConnectedSolanaWalletName(connected && wallet ? wallet.adapter.name : null);
  }, [connected, wallet]);

  return null;
}

function SolanaWalletErrorToast({ error, onDismiss }: { error: string | null; onDismiss: () => void }) {
  const { connected } = useWallet();

  useEffect(() => {
    if (connected) onDismiss();
  }, [connected, onDismiss]);

  if (!error) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[9999] max-w-sm rounded-lg border border-red-500/40 bg-[#1a0a0a] px-4 py-3 text-sm text-red-200 shadow-lg flex items-start gap-2">
      <span className="flex-1">{error}</span>
      <button onClick={onDismiss} className="text-red-300 hover:text-white shrink-0" aria-label="Dismiss">
        <X size={16} />
      </button>
    </div>
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  // Telegram's WebView has no browser extension to connect Phantom/Solflare
  // through (same reason the EVM wallet list above drops to WalletConnect-
  // only there) — dropping the direct adapters there too, instead of
  // leaving them in the list to show as permanently "not detected", mirrors
  // that. The WC adapter itself is included either way: on the normal web
  // app it's simply one more option alongside the direct adapters (its own
  // modal, via @reown/appkit under the hood, handles the QR/deep-link UI).
  const solanaWallets = useMemo(() => {
    const wcAdapter = new WalletConnectWalletAdapter({
      network: WalletAdapterNetwork.Mainnet,
      options: { projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "", metadata: WC_METADATA },
    });
    return isTelegramMiniApp() ? [wcAdapter] : [new PhantomWalletAdapter(), new SolflareWalletAdapter(), wcAdapter];
  }, []);
  const [walletError, setWalletError] = useState<string | null>(null);

  // Without this, wallet-adapter-react swallows every connection failure with
  // nothing but a console.error — no UI feedback at all. The most common
  // trigger (WalletNotReadyError, when the extension isn't installed/enabled)
  // then looks exactly like "nothing happens" when clicking Phantom/Solflare.
  const handleWalletError = useCallback((error: WalletError) => {
    console.error("[solana wallet]", error);
    setWalletError(
      error.name === "WalletNotReadyError"
        ? "Wallet not detected — make sure the extension is installed and enabled, then reload the page."
        : error.message || "Wallet connection failed."
    );
  }, []);

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider theme={rhWalletTheme}>
          <ConnectionProvider endpoint={SOLANA_RPC_ENDPOINT} config={SOLANA_CONNECTION_CONFIG}>
            {/* autoConnect isn't just "reconnect on page load" — wallet-adapter-react
                only calls adapter.connect() after WalletModal's select() if autoConnect
                is truthy. With it false, picking Phantom/Solflare in the modal just
                records the selection and never actually opens the extension — exactly
                the "nothing happens" symptom this fixes. */}
            <WalletProvider wallets={solanaWallets} autoConnect onError={handleWalletError}>
              <WalletModalProvider>
                <LifiSolanaWalletSync />
                <SuiWalletProvider>
                  {children}
                </SuiWalletProvider>
                <SolanaWalletErrorToast error={walletError} onDismiss={() => setWalletError(null)} />
              </WalletModalProvider>
            </WalletProvider>
          </ConnectionProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
