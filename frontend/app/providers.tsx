"use client";

import { useMemo } from "react";
import { WagmiProvider, createConfig, createStorage, http } from "wagmi";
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
} from "viem/chains";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RainbowKitProvider, getDefaultConfig } from "@rainbow-me/rainbowkit";
import "@rainbow-me/rainbowkit/styles.css";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import "@solana/wallet-adapter-react-ui/styles.css";
import { chains } from "@/config/chains";
import { rhWalletTheme } from "@/config/walletTheme";

// Every feature (swap, stake, create, ...) lives on its own subdomain
// (swap.hoodxchange.com, stake.hoodxchange.com, ...) via middleware.ts's
// redirects, which makes each one a separate browser origin. wagmi's default
// storage is window.localStorage, which browsers partition per-origin — so a
// wallet connected on one subdomain looked "disconnected" on every other one.
// Cookies scoped to the parent domain (.hoodxchange.com) are shared across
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
  return window.location.hostname.endsWith("hoodxchange.com") ? "; domain=.hoodxchange.com" : "";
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
const BRIDGE_EXTERNAL_CHAINS = [ethereumMainnet, arbitrum, base, optimism, polygon, bsc, avalanche, linea, monad];

export const wagmiConfig = getDefaultConfig({
  appName: "HoodXchange",
  projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "",
  chains: [
    ...chains.map((c) => ({
      id: c.chainId,
      name: c.name,
      nativeCurrency: { name: c.nativeCurrencyLabel, symbol: c.nativeCurrencyLabel, decimals: 18 },
      rpcUrls: { default: { http: [c.rpcUrl] } },
    })),
    ...BRIDGE_EXTERNAL_CHAINS,
  ] as any,
  transports: {
    ...Object.fromEntries(chains.map((c) => [c.chainId, http(c.rpcUrl)])),
    ...Object.fromEntries(BRIDGE_EXTERNAL_CHAINS.map((c) => [c.id, http()])),
  },
  storage: createStorage({ storage: crossSubdomainCookieStorage, key: "hoodxchange.wallet" }),
});

const queryClient = new QueryClient();

// Swap for a paid RPC (Helius/QuickNode/Alchemy) before production —
// the public mainnet-beta endpoint rate-limits aggressively under real traffic.
const SOLANA_RPC_ENDPOINT =
  process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";

export function Providers({ children }: { children: React.ReactNode }) {
  const solanaWallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider theme={rhWalletTheme}>
          <ConnectionProvider endpoint={SOLANA_RPC_ENDPOINT}>
            <WalletProvider wallets={solanaWallets} autoConnect={false}>
              <WalletModalProvider>{children}</WalletModalProvider>
            </WalletProvider>
          </ConnectionProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
