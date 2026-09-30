"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { Wallet } from "lucide-react";
import { useConnect } from "wagmi";
import { useTelegramWebApp } from "@/lib/telegram";

const SIZES = {
  sm: { pad: "px-3 py-1.5 text-xs gap-1.5", icon: 14 },
  md: { pad: "px-4 py-2 text-sm gap-2", icon: 16 },
  lg: { pad: "px-6 py-3.5 text-base gap-2.5", icon: 20 },
} as const;

export function ConnectWalletButton({
  size = "md",
  full = false,
  showNetworkSelector = false,
}: {
  size?: keyof typeof SIZES;
  full?: boolean;
  // Every page but Swap runs on a single chain (Nav.tsx force-switches the
  // wallet back to it), so the network button is only useful — and only
  // shown — on Swap, where its cross-chain mode makes picking the origin
  // chain the point.
  showNetworkSelector?: boolean;
}) {
  const { pad, icon } = SIZES[size];
  const { connectors, connect } = useConnect();
  const { isTelegram } = useTelegramWebApp();

  // Telegram's WebView has no real browser extension for MetaMask/Trust/
  // Phantom to inject into, so WalletConnect (deep link/QR) is the only
  // wallet option there (see providers.tsx) — going straight to its own
  // modal skips a picker that would otherwise show a single, redundant
  // entry. Outside Telegram there's a real picker (MetaMask, Trust,
  // Phantom, WalletConnect) worth showing, so this shortcut only applies
  // inside Telegram. RainbowKit registers two wagmi connectors for a
  // WalletConnect wallet entry: one with showQrModal:false (its own picker
  // + inline QR screen) and one with showQrModal:true, flagged via
  // rkDetails.isWalletConnectModalConnector (the official WalletConnect/
  // Web3Modal popup) — that's the one to connect through directly.
  const handleConnect = (openConnectModal: () => void) => {
    const modalConnector = isTelegram
      ? connectors.find(
          (c) => (c as { rkDetails?: { isWalletConnectModalConnector?: boolean } }).rkDetails?.isWalletConnectModalConnector
        )
      : undefined;
    if (modalConnector) {
      connect({ connector: modalConnector });
    } else {
      openConnectModal();
    }
  };

  return (
    <ConnectButton.Custom>
      {({ account, chain, openAccountModal, openChainModal, openConnectModal, authenticationStatus, mounted }) => {
        const ready = mounted && authenticationStatus !== "loading";
        const connected = ready && account && chain && (authenticationStatus === "authenticated" || !authenticationStatus);

        if (!ready) {
          return <div aria-hidden className="opacity-0 pointer-events-none" style={{ height: 1 }} />;
        }

        if (!connected) {
          return (
            <button
              type="button"
              onClick={() => handleConnect(openConnectModal)}
              className={`inline-flex items-center justify-center rounded-full font-extrabold text-[#0A0D11] bg-grad-metal border border-silver/40 shadow-metalGloss transition-all duration-200 hover:-translate-y-0.5 hover:brightness-110 ${pad} ${full ? "w-full" : ""}`}
            >
              <Wallet size={icon} strokeWidth={2.4} />
              Connect<span className="hidden sm:inline"> Wallet</span>
            </button>
          );
        }

        if (chain.unsupported) {
          return (
            <button
              type="button"
              onClick={openChainModal}
              className={`inline-flex items-center justify-center rounded-full font-bold text-down border border-down/40 bg-down/10 ${pad}`}
            >
              Wrong network
            </button>
          );
        }

        return (
          <div className="flex items-center gap-2">
            {showNetworkSelector && (
              <button
                type="button"
                onClick={openChainModal}
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border border-line text-xs text-muted hover:border-green transition-colors"
              >
                {chain.hasIcon && chain.iconUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={chain.iconUrl} alt={chain.name ?? "chain"} className="w-4 h-4 rounded-full" />
                )}
                {chain.name}
              </button>
            )}
            <button
              type="button"
              onClick={openAccountModal}
              className="px-3 py-1.5 rounded-full border border-green/40 bg-panel text-xs sm:text-sm font-bold text-green-lite hover:border-green transition-colors"
            >
              {account.displayName}
            </button>
          </div>
        );
      }}
    </ConnectButton.Custom>
  );
}
