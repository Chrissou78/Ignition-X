"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { useAccount, useDisconnect, useConnect } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { Wallet, ChevronDown } from "lucide-react";
import { useSuiWallet } from "@/lib/suiWallet";
import { useTelegramWebApp } from "@/lib/telegram";
import { useSubdomain } from "@/lib/subdomain-context";
import { WalletStatus } from "@/components/swap/WalletStatus";

// omniswap-style "one modal, every connected wallet, each independently
// disconnectable" — RainbowKit's own account modal only ever knows about
// the EVM connection (no API to inject Solana/Sui rows into it), so this
// is a separate dropdown built from the same WalletStatus row used on the
// swap page's per-side indicators, just without a "From"/"To" prefix.
export function MultiWalletButton() {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuRect, setMenuRect] = useState({ top: 0, left: 0, width: 260 });

  const { address, chain, isConnected: evmConnected } = useAccount();
  const { disconnect: disconnectEvm } = useDisconnect();
  const { connectors, connect } = useConnect();
  const { openConnectModal } = useConnectModal();
  const { isTelegram } = useTelegramWebApp();

  const { publicKey: solanaPublicKey, connecting: solanaConnecting, disconnect: disconnectSolana } = useWallet();
  const { setVisible: setSolanaModalVisible } = useWalletModal();

  const suiWallet = useSuiWallet();

  // Every non-swap page runs on Robinhood chain only — Solana/Sui wallets
  // are only ever relevant when swap's cross-chain mode could actually
  // target them, so they're hidden everywhere else rather than showing a
  // "Connect" row for a chain type that page can't do anything with.
  const subdomain = useSubdomain();
  const pathname = usePathname();
  const showNonEvm = subdomain === "swap" || pathname.includes("/swap");

  const connectedCount = [evmConnected, showNonEvm && !!solanaPublicKey, showNonEvm && !!suiWallet.account].filter(Boolean).length;

  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = e.target as Node;
      if (!wrapperRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  useEffect(() => {
    if (!open || !triggerRef.current) return;
    const margin = 16;
    const update = () => {
      const rect = triggerRef.current!.getBoundingClientRect();
      const width = 260;
      const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
      setMenuRect({ top: rect.bottom + 6, left, width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  // Same "skip RainbowKit's own picker inside Telegram" shortcut
  // ConnectWalletButton uses — WalletConnect is the only EVM option there.
  const handleConnectEvm = () => {
    const modalConnector = isTelegram
      ? connectors.find((c) => (c as { rkDetails?: { isWalletConnectModalConnector?: boolean } }).rkDetails?.isWalletConnectModalConnector)
      : undefined;
    if (modalConnector) connect({ connector: modalConnector });
    else openConnectModal?.();
  };

  return (
    <div className="relative inline-flex" ref={wrapperRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-green/40 bg-panel text-xs sm:text-sm font-bold text-green-lite hover:border-green transition-colors"
      >
        <Wallet size={14} />
        {connectedCount > 0 ? `${connectedCount} connected` : "Connect"}
        <ChevronDown size={13} />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-50 rounded-xl border border-line bg-panel shadow-panel p-3"
            style={{ top: menuRect.top, left: menuRect.left, width: menuRect.width }}
          >
            <WalletStatus
              kind="evm"
              networkName={chain?.name}
              address={address}
              onConnect={handleConnectEvm}
              onDisconnect={() => disconnectEvm()}
            />
            {showNonEvm && (
              <WalletStatus
                kind="solana"
                address={solanaPublicKey?.toBase58()}
                connecting={solanaConnecting}
                onConnect={() => setSolanaModalVisible(true)}
                onDisconnect={() => disconnectSolana().catch(() => {})}
                disabledReason={isTelegram ? "Not available in Telegram" : undefined}
              />
            )}
            {showNonEvm && (
              <WalletStatus
                kind="sui"
                address={suiWallet.account?.address}
                connecting={suiWallet.connecting}
                onConnect={() => suiWallet.wallets[0] && suiWallet.connect(suiWallet.wallets[0].name)}
                onDisconnect={() => suiWallet.disconnect()}
                disabledReason={isTelegram ? "Not available in Telegram" : undefined}
              />
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
