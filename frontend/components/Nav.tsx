"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useAccount, useChainId } from "wagmi";
import { chains, getChainConfig } from "@/config/chains";

export function Nav({ activeChainSlug }: { activeChainSlug: string }) {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const router = useRouter();
  const pathname = usePathname();
  const lastSynced = useRef<number | null>(null);

  // Single source of truth: whatever network the wallet is actually
  // connected to (chosen via RainbowKit's chain dropdown) drives the URL.
  // We never let a stale/bookmarked URL silently diverge from the wallet.
  useEffect(() => {
    if (!isConnected) return;
    if (lastSynced.current === chainId) return;

    const target = chains.find((c) => c.chainId === chainId);
    if (!target) {
      // Wallet switched to a network this app doesn't support (yet) —
      // leave the current route alone rather than guessing.
      return;
    }

    lastSynced.current = chainId;
    if (target.slug === activeChainSlug) return;

    const subPath = pathname?.replace(`/${activeChainSlug}`, "") ?? "";
    router.replace(`/${target.slug}${subPath}`);
  }, [chainId, isConnected, activeChainSlug, pathname, router]);

  const activeChain = getChainConfig(activeChainSlug);

  return (
    <header className="fixed top-0 left-0 right-0 z-50 flex items-center gap-6 px-6 py-3 bg-bg/80 backdrop-blur-md border-b border-line">
      <Link href={`/${activeChainSlug}`} className="flex items-center gap-2 font-black">
        <span className="font-display text-lg tracking-wide">
          RH<span className="text-gold">LAUNCH</span>
        </span>
        {activeChain?.isTestnet && (
          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-400">
            TESTNET
          </span>
        )}
      </Link>

      <nav className="hidden md:flex items-center gap-5 text-sm font-medium text-muted ml-4">
        <Link href={`/${activeChainSlug}/create`} className="transition-colors hover:text-gold-lite">
          Launch a token
        </Link>
        <Link href={`/${activeChainSlug}/swap`} className="transition-colors hover:text-gold-lite">
          Swap
        </Link>
        <Link href={`/${activeChainSlug}/stake`} className="transition-colors hover:text-gold-lite">
          Stake
        </Link>
        <Link href={`/${activeChainSlug}/disperse`} className="transition-colors hover:text-gold-lite">
          Disperse
        </Link>
      </nav>

      <div className="ml-auto">
        <ConnectButton
          showBalance={false}
          chainStatus="icon"
          accountStatus={{
            smallScreen: "avatar",
            largeScreen: "full",
          }}
        />
      </div>
    </header>
  );
}
