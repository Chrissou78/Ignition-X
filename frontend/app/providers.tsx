"use client";

import { WagmiProvider, createConfig, http } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RainbowKitProvider, getDefaultConfig } from "@rainbow-me/rainbowkit";
import "@rainbow-me/rainbowkit/styles.css";
import { chains } from "@/config/chains";
import { rhWalletTheme } from "@/config/walletTheme";

export const wagmiConfig = getDefaultConfig({
  appName: "Launchpad",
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

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider theme={rhWalletTheme}>{children}</RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
