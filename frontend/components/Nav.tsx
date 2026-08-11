"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { usePathname } from "next/navigation";
import { useAccount, useChainId, useSwitchChain } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { MultiWalletButton } from "@/components/MultiWalletButton";
import { FeatureLink } from "@/components/FeatureLink";
import { useSubdomain } from "@/lib/subdomain-context";
import { homeHref, docsHref } from "@/lib/routes";

export function Nav({ activeChainSlug }: { activeChainSlug: string }) {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const { switchChain } = useSwitchChain();
  const pathname = usePathname();
  const lastSynced = useRef<string | null>(null);
  const subdomain = useSubdomain();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);

  // Every launchpad page is bound to one chain, so the wallet is pulled back
  // to that chain rather than the page following the wallet — otherwise a
  // wallet left on Arbitrum (e.g. after a cross-chain swap) silently makes
  // every contract read/write on the page target the wrong network.
  //
  // Swap is the deliberate exception: its cross-chain mode (via LI.FI)
  // switches networks as part of its own flow, so forcing it back mid-swap
  // would fight the user (and the in-flight LI.FI execution itself).
  useEffect(() => {
    if (!isConnected) return;
    if (subdomain === "swap" || pathname.includes("/swap")) return;

    const target = getChainConfig(activeChainSlug);
    if (!target || chainId === target.chainId) return;

    // Only prompt once per wrong-chain state: if the user dismisses the
    // wallet's switch dialog, chainId stays put and this effect would
    // otherwise re-fire and re-prompt on every render.
    const attemptKey = `${chainId}->${target.chainId}`;
    if (lastSynced.current === attemptKey) return;
    lastSynced.current = attemptKey;

    switchChain?.({ chainId: target.chainId });
  }, [chainId, isConnected, activeChainSlug, pathname, subdomain, switchChain]);

  useEffect(() => { setMobileOpen(false); setToolsOpen(false); }, [pathname]);

  // Click-driven rather than hover-driven on purpose: a hover-open menu
  // combined with a click-toggle button cancels itself out (hover opens,
  // the click then closes), and hover doesn't exist on touch at all. So
  // the dropdown needs the usual click-outside / Escape dismissal instead.
  useEffect(() => {
    if (!toolsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) setToolsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [toolsOpen]);

  const activeChain = getChainConfig(activeChainSlug);

  // Skip whichever link matches the subdomain we're already on — its own
  // nav entry would either be a no-op or (for chain-scoped features) point
  // at a path that doesn't exist, since the subdomain itself implies the
  // feature instead of it being a path segment.
  // Grouped under a "Tools" dropdown rather than sitting flat in the bar:
  // the utility pages (swap/disperse/locker/pool) had grown to the point of
  // crowding out the launchpad's own links, and the Locker had no entry at
  // all. Order per request: Swap, Disperse, Locker, Pool.
  const TOOLS: { feature: string; label: string }[] = [
    { feature: "swap", label: "Swap" },
    { feature: "disperse", label: "Disperse" },
    { feature: "lock", label: "Locker" },
    { feature: "pool", label: "Pool" },
  ];

  // Same "skip the page we're already on" rule as the flat links below —
  // its own entry would be a no-op, or point at a path that doesn't exist
  // (the subdomain already implies the feature).
  const visibleTools = TOOLS.filter((t) => subdomain !== t.feature);

  const mainLinks = (
    <>
      {subdomain !== "leaderboard" && (
        <FeatureLink feature="leaderboard" chainSlug={activeChainSlug} className="transition-colors hover:text-green">Leaderboard</FeatureLink>
      )}
      {subdomain !== "stake" && (
        <FeatureLink feature="stake" chainSlug={activeChainSlug} className="transition-colors hover:text-green">Stake</FeatureLink>
      )}
      {subdomain !== "launch" && (
        <FeatureLink feature="launch" chainSlug={activeChainSlug} className="transition-colors hover:text-green">Launch</FeatureLink>
      )}
      {/* NFT launchpad (Phase 2) — real, un-gated feature now, split out
          from the old combined "NFT/RWA" link. */}
      {subdomain !== "nft" && (
        <FeatureLink feature="nft" chainSlug={activeChainSlug} className="transition-colors hover:text-green">NFT</FeatureLink>
      )}
      {/* Admin-only for the moment — the nav entry itself stays visible to
          everyone (so it isn't a secret the page exists), the actual gate
          is the signed-message check on the RWA page itself. See
          app/[chain]/rwa/page.tsx. Last in the list per explicit request. */}
      {subdomain !== "rwa" && (
        <FeatureLink feature="rwa" chainSlug={activeChainSlug} className="transition-colors hover:text-green">RWA</FeatureLink>
      )}
      {/* Chain-agnostic — always the root domain's /docs, not a FeatureLink
          (there's no chainSlug-scoped or subdomain version of it). */}
      <a href={docsHref(subdomain)} className="transition-colors hover:text-green">Docs</a>
    </>
  );

  return (
    <header className="fixed top-0 left-0 right-0 z-50 bg-gradient-to-b from-bg/95 to-bg/70 backdrop-blur-md border-b border-line">
      <div className="max-w-6xl mx-auto flex items-center gap-3 sm:gap-6 px-4 sm:px-6 py-3">
        <a href={homeHref(activeChainSlug, subdomain)} className="flex items-center gap-2 sm:gap-2.5 font-black min-w-0">
          <Image
            src="/logo.png"
            alt="HoodXchange"
            width={30}
            height={30}
            priority
            className="rounded-full shadow-[0_0_16px_-2px_rgba(102,169,131,0.55)] w-[30px] h-[30px] sm:w-9 sm:h-9"
          />
          <span className="font-display text-base sm:text-xl uppercase tracking-wide whitespace-nowrap">
            HOOD<span className="text-green">X</span>CHANGE
          </span>
          {activeChain?.isTestnet && (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-400">
              TESTNET
            </span>
          )}
        </a>

        <nav className="hidden md:flex items-center gap-5 text-sm font-semibold text-muted ml-4">
          {visibleTools.length > 0 && (
            <div className="relative" ref={toolsRef}>
              <button
                type="button"
                onClick={() => setToolsOpen((v) => !v)}
                aria-expanded={toolsOpen}
                className={`inline-flex items-center gap-1 transition-colors hover:text-green ${toolsOpen ? "text-green" : ""}`}
              >
                Tools
                <ChevronDown size={14} className={`transition-transform ${toolsOpen ? "rotate-180" : ""}`} />
              </button>
                      {toolsOpen && (
                <div className="absolute left-0 top-full pt-2">
                  <div className="min-w-[9rem] rounded-panel border border-line bg-panel shadow-panel py-1.5">
                    {visibleTools.map((t) => (
                      <FeatureLink
                        key={t.feature}
                        feature={t.feature}
                        chainSlug={activeChainSlug}
                        className="block px-3 py-1.5 transition-colors hover:text-green hover:bg-raise/40"
                      >
                        {t.label}
                      </FeatureLink>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          {mainLinks}
        </nav>

        <div className="ml-auto flex items-center gap-3">
          <MultiWalletButton />
          <button
            className="md:hidden p-2 -mr-2"
            aria-label="Toggle menu"
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((v) => !v)}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              {mobileOpen ? (
                <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
              ) : (
                <path d="M4 6h16M4 12h16M4 18h16" strokeLinecap="round" />
              )}
            </svg>
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav className="md:hidden flex flex-col gap-4 px-6 py-4 border-t border-line text-sm font-semibold text-muted bg-bg">
          {/* Deliberately flat rather than a nested collapsible — on a phone
              an extra tap to reach Swap is worse than a slightly longer list.
              The heading keeps the same grouping legible. */}
          {visibleTools.length > 0 && (
            <>
              <span className="text-[10px] uppercase tracking-[0.2em] text-muted/60">Tools</span>
              {visibleTools.map((t) => (
                <FeatureLink key={t.feature} feature={t.feature} chainSlug={activeChainSlug} className="pl-3 transition-colors hover:text-green">
                  {t.label}
                </FeatureLink>
              ))}
              <span className="border-t border-line -mx-2" />
            </>
          )}
          {mainLinks}
        </nav>
      )}
    </header>
  );
}
