import { createConfig, http } from "wagmi";
import { getDefaultConfig } from "@rainbow-me/rainbowkit";
import { chains } from "@/config/chains";

// Testnet is excluded from the wallet's network switcher — it stays in
// config/chains.ts (and reachable via its own route) for internal testing,
// it just isn't offered as a network choice to regular users' wallets.
const walletChains = chains.filter((c) => !c.isTestnet);

export const wagmiConfig = getDefaultConfig({
  appName: "HoodXchange",
  projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "",
  chains: walletChains.map((c) => ({
    id: c.chainId,
    name: c.name,
    nativeCurrency: { name: c.nativeCurrencyLabel, symbol: c.nativeCurrencyLabel, decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
  })) as any,
  transports: Object.fromEntries(walletChains.map((c) => [c.chainId, http(c.rpcUrl)])),
});