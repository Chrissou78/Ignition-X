"use client";

// Minimal Sui wallet connection — deliberately NOT @mysten/dapp-kit (that
// pulls in its own full modal UI + React Query state, redundant with what
// this app already has for Solana). Sui wallets (Phantom, Sui Wallet, etc.)
// register through the same Wallet Standard registry Solana wallets use
// (@wallet-standard/app), just under Sui-specific feature names — so this
// mirrors @solana/wallet-adapter-react's role with a fraction of the surface
// area: discover Sui-capable wallets, connect/disconnect one, expose the
// active account.
import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from "react";
import { getWallets } from "@wallet-standard/app";
import type { Wallet } from "@wallet-standard/base";
import type { WalletAccount } from "@wallet-standard/base";
import { SuiSignTransaction, type WalletWithSuiFeatures } from "@mysten/wallet-standard";
import { setConnectedSuiWallet } from "@/lib/lifiSuiWallet";
import { registerSuiWalletConnect } from "@/lib/suiWalletConnect";

function isSuiWallet(wallet: Wallet): wallet is WalletWithSuiFeatures {
  return SuiSignTransaction in wallet.features;
}

// A real extension (if one's installed and can actually inject into this
// page) is preferable to a fresh WalletConnect QR/deep-link flow, so it
// sorts first — this is also what makes Telegram "just work" without any
// Telegram-specific branching here: no extension can inject into Telegram's
// WebView at all, so registerSuiWalletConnect()'s entry is the ONLY thing
// that ever ends up in this list there, and this sort is a no-op.
function sortWithWalletConnectLast(wallets: WalletWithSuiFeatures[]): WalletWithSuiFeatures[] {
  return [...wallets].sort((a, b) => Number(a.name === "WalletConnect") - Number(b.name === "WalletConnect"));
}

interface SuiWalletState {
  wallets: WalletWithSuiFeatures[];
  wallet: WalletWithSuiFeatures | null;
  account: WalletAccount | null;
  connecting: boolean;
  error: string | null;
  connect: (walletName: string) => Promise<void>;
  disconnect: () => void;
}

const SuiWalletContext = createContext<SuiWalletState | null>(null);

export function SuiWalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<WalletWithSuiFeatures[]>([]);
  const [wallet, setWallet] = useState<WalletWithSuiFeatures | null>(null);
  const [account, setAccount] = useState<WalletAccount | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    registerSuiWalletConnect();
    const registry = getWallets();
    const refresh = () => setWallets(sortWithWalletConnectLast(registry.get().filter(isSuiWallet)));
    refresh();
    const offRegister = registry.on("register", refresh);
    const offUnregister = registry.on("unregister", refresh);
    return () => {
      offRegister();
      offUnregister();
    };
  }, []);

  useEffect(() => {
    setConnectedSuiWallet(wallet && account ? { walletName: wallet.name, account } : null);
  }, [wallet, account]);

  const connect = useCallback(
    async (walletName: string) => {
      const target = wallets.find((w) => w.name === walletName);
      if (!target) return;
      setConnecting(true);
      setError(null);
      try {
        const result = await target.features["standard:connect"].connect();
        const acc = result.accounts[0];
        if (!acc) throw new Error("No account returned by wallet.");
        setWallet(target);
        setAccount(acc);
      } catch (e: any) {
        setError(e?.message ?? "Failed to connect Sui wallet.");
      } finally {
        setConnecting(false);
      }
    },
    [wallets]
  );

  const disconnect = useCallback(() => {
    const disconnectFeature = wallet?.features["standard:disconnect"];
    if (disconnectFeature) disconnectFeature.disconnect().catch(() => {});
    setWallet(null);
    setAccount(null);
  }, [wallet]);

  return (
    <SuiWalletContext.Provider value={{ wallets, wallet, account, connecting, error, connect, disconnect }}>
      {children}
    </SuiWalletContext.Provider>
  );
}

export function useSuiWallet(): SuiWalletState {
  const ctx = useContext(SuiWalletContext);
  if (!ctx) throw new Error("useSuiWallet must be used within SuiWalletProvider");
  return ctx;
}
