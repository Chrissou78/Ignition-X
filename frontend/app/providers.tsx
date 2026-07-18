"use client";

import { useMemo } from "react";
import { WagmiProvider, createConfig, http } from "wagmi";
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

export const wagmiConfig = getDefaultConfig({
  appName: "HoodXchange",
  projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "",
  chains: chains.map((c) => ({
    id: c.chainId,
    name: c.name,
    nativeCurrency: { name: c.nativeCurrencyLabel, symbol: c.nativeCurrencyLabel, decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
  })) as any,
  transports: Object.fromEntries(chains.map((c) => [c.chainId, http(c.rpcUrl)])),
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
