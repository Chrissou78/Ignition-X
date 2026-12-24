"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { usePathname } from "next/navigation";
import { useAccount, useChainId, useSwitchChain } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { ChainPicker } from "@/components/ChainPicker";
import { registryBySegment } from "@/lib/chainRegistry";
import { MultiWalletButton } from "@/components/MultiWalletButton";
import { FeatureLink } from "@/components/FeatureLink";
import { useSubdomain } from "@/lib/subdomain-context";
import { homeHref, docsHref } from "@/lib/routes";

/** `activeChainSlug` is the chain the nav links point at. `pageChainSlug` is the chain the page itself is about (what the
 *  picker shows as selected and what the wallet hint compares against); it differs only on a coming-soon page, whose
 *  links point at the default chain. */
export function Nav({ activeChainSlug, pageChainSlug = activeChainSlug }: { activeChainSlug: string; pageChainSlug?: string }) {
  const { isConnected, chainId: walletChainId, chain: walletChain } = useAccount();
  const fallbackChainId = useChainId();
  const { switchChain } = useSwitchChain();
  const pathname = usePathname();
  const subdomain = useSubdomain();
  const [mobileOpen, setMobileOpen] = useState(false);
  // At most one dropdown open at a time — null when none is. Two independent
  // booleans let both stand open at once and overlap each other.
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menusRef = useRef<HTMLDivElement>(null);
  // The header is fixed, so in-flow content starts underneath it. Its bar's height (which changes with the wallet
  // button and the breakpoint) is published as --nav-h for anything that must sit just below it, such as the home
  // page ticker. The bar alone is measured, not the whole header, so opening the mobile menu does not move the page.
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const publish = () => document.documentElement.style.setProperty("--nav-h", `${Math.ceil(el.getBoundingClientRect().height) + 1}px`);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The wallet is NOT switched on navigation: a page bound to one chain only reads that chain, and every write switches
  // the wallet first (see the write paths). This is just a passive hint, shown when the wallet sits on another chain than
  // the page. Swap is left alone (its cross-chain mode switches networks as part of its own flow), and so is a page whose
  // chain is not live yet (there is nothing to switch to).
  const pageChain = registryBySegment(pageChainSlug);
  // The testnet is not in the wallet config (providers.tsx), so there is nothing to switch to there either.
  const pageChainLive = pageChain?.status === "live" && !pageChain.isTestnet ? pageChain : undefined;
  const connectedChainId = walletChainId ?? fallbackChainId;
  const onSwap = subdomain === "swap" || pathname.includes("/swap");
  const showWalletHint = isConnected && !onSwap && pageChainLive !== undefined && connectedChainId !== pageChainLive.chainId;
  // A thin strip under the bar, not a button in it: beside the links, picker and wallet button there is no room at any
  // width (the bar is capped at max-w-6xl). It sits inside the measured block, so the page still starts below the header.
  const walletHintButton = showWalletHint ? (
    <button
      type="button"
      onClick={() => switchChain({ chainId: pageChainLive.chainId })}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-yellow-500/40 bg-yellow-500/10 px-2.5 py-1 text-xs font-semibold text-yellow-300 transition-colors hover:bg-yellow-500/20"
    >
      Wallet on {walletChain?.name ?? `chain ${connectedChainId}`} <span aria-hidden>·</span> Switch to {pageChainLive.shortName}
    </button>
  ) : null;

  useEffect(() => { setMobileOpen(false); setOpenMenu(null); }, [pathname]);

  // Click-driven rather than hover-driven on purpose: a hover-open menu
  // combined with a click-toggle button cancels itself out (hover opens,
  // the click then closes), and hover doesn't exist on touch at all. So
  // the dropdown needs the usual click-outside / Escape dismissal instead.
  //
  // One listener pair covers both menus: they share a wrapper, so a click
  // that lands inside either one is inside the wrapper, and a click on the
  // other menu's button switches which is open rather than closing both.
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menusRef.current && !menusRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const activeChain = getChainConfig(activeChainSlug);

  // Two groups, then three flat links. The bar had grown to eight items with
  // no shape to it; grouping by what a visitor came to DO — make something,
  // or use something — keeps it to five.
  //
  // Every entry skips itself when we're already on that feature's subdomain:
  // its own link would be a no-op, or point at a path that doesn't exist,
  // since the subdomain already implies the feature rather than it being a
  // path segment.
  const MENUS: { key: string; label: string; items: { feature: string; label: string }[] }[] = [
    {
      key: "launchpad",
      label: "Launchpad",
      items: [
        { feature: "create", label: "Create" },
        { feature: "nft", label: "NFT" },
        // Still admin-gated on the page itself; the entry stays visible so
        // the feature isn't a secret. See app/[chain]/rwa/page.tsx.
        { feature: "rwa", label: "RWA" },
      ],
    },
    {
      key: "tools",
      label: "Tools",
      items: [
        { feature: "swap", label: "Bridge" },
        { feature: "disperse", label: "Disperse" },
        { feature: "lock", label: "Locker" },
        { feature: "pool", label: "Pool" },
      ],
    },
  ];

  const visibleMenus = MENUS.map((m) => ({
    ...m,
    items: m.items.filter((i) => subdomain !== i.feature),
  })).filter((m) => m.items.length > 0);

  const mainLinks = (
    <>
      {/* Stake sits flat beside Leaderboard rather than inside Tools: both
          are places you go to see where you stand, not utilities you use on
          a token. */}
      {subdomain !== "stake" && (
        <FeatureLink feature="stake" chainSlug={activeChainSlug} className="transition-colors hover:text-chrome">Stake</FeatureLink>
      )}
      {subdomain !== "leaderboard" && (
        <FeatureLink feature="leaderboard" chainSlug={activeChainSlug} className="transition-colors hover:text-chrome">Leaderboard</FeatureLink>
      )}
      {/* Chain-agnostic — always the root domain's /docs, not a FeatureLink
          (there's no chainSlug-scoped or subdomain version of it). */}
      <a href={docsHref(subdomain)} className="transition-colors hover:text-chrome">Docs</a>
      {/* PROBETS. It had its own navy-and-orange identity and the one coloured
          entry in the bar; it is in the platform's steel now, so it reads
          like the other links. */}
      {subdomain !== "bet" && (
        <FeatureLink
          feature="bet"
          chainSlug={activeChainSlug}
          className="transition-colors hover:text-chrome"
        >
          Predict
        </FeatureLink>
      )}
    </>
  );

  return (
    <header className="fixed top-0 left-0 right-0 z-50 bg-gradient-to-b from-bg/95 to-bg/70 backdrop-blur-md border-b border-line">
      <div ref={barRef}>
      <div className="max-w-6xl mx-auto flex items-center gap-3 sm:gap-6 px-4 sm:px-6 py-3">
        <a href={homeHref(activeChainSlug, subdomain)} className="flex items-center gap-2 sm:gap-2.5 font-black min-w-0">
          {/* The badge is cut out on transparency, so it sits on the board
              the way it does in the artwork: a drop shadow, not a halo. */}
          <Image
            src="/brand/ignitionx-logo-256.webp"
            alt="Ignition X"
            width={36}
            height={36}
            priority
            className="drop-shadow-[0_3px_6px_rgba(0,0,0,0.7)] w-[30px] h-[30px] sm:w-9 sm:h-9"
          />
          <span className="font-display text-base sm:text-xl uppercase tracking-wide whitespace-nowrap">
            IGNITION <span className="text-ignite">X</span>
          </span>
          {activeChain?.isTestnet && (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-400">
              TESTNET
            </span>
          )}
        </a>

        <nav className="hidden lg:flex items-center gap-5 text-sm font-semibold text-muted ml-4">
          <div className="flex items-center gap-5" ref={menusRef}>
            {visibleMenus.map((menu) => (
              <div key={menu.key} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenu((v) => (v === menu.key ? null : menu.key))}
                  aria-expanded={openMenu === menu.key}
                  className={`inline-flex items-center gap-1 transition-colors hover:text-chrome ${
                    openMenu === menu.key ? "text-ignite" : ""
                  }`}
                >
                  {menu.label}
                  <ChevronDown
                    size={14}
                    className={`transition-transform ${openMenu === menu.key ? "rotate-180" : ""}`}
                  />
                </button>
                {openMenu === menu.key && (
                  <div className="absolute left-0 top-full pt-2">
                    <div className="min-w-[9rem] rounded-panel border border-line bg-panel shadow-panel py-1.5">
                      {menu.items.map((item) => (
                        <FeatureLink
                          key={item.feature}
                          feature={item.feature}
                          chainSlug={activeChainSlug}
                          className="block px-3 py-1.5 transition-colors hover:text-chrome hover:bg-raise/40"
                        >
                          {item.label}
                        </FeatureLink>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          {mainLinks}
        </nav>

        <div className="ml-auto flex items-center gap-3">
          <ChainPicker pageChainSlug={pageChainSlug} className="hidden md:block" compactBelowXl />
          <MultiWalletButton />
          <button
            className="lg:hidden p-2 -mr-2"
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

      {walletHintButton && <div className="border-t border-line px-4 sm:px-6 py-1.5 flex justify-center">{walletHintButton}</div>}
      </div>

      {mobileOpen && (
        <nav className="lg:hidden flex flex-col gap-4 px-6 py-4 border-t border-line text-sm font-semibold text-muted bg-bg">
          <div className="md:hidden">
            <ChainPicker pageChainSlug={pageChainSlug} menuAlign="left" />
          </div>
          {/* Deliberately flat rather than nested collapsibles — on a phone an
              extra tap to reach Swap is worse than a slightly longer list.
              The headings keep the same grouping legible. */}
          {visibleMenus.map((menu) => (
            <div key={menu.key} className="flex flex-col gap-4">
              <span className="text-[10px] uppercase tracking-[0.2em] text-muted/60">{menu.label}</span>
              {menu.items.map((item) => (
                <FeatureLink
                  key={item.feature}
                  feature={item.feature}
                  chainSlug={activeChainSlug}
                  className="pl-3 transition-colors hover:text-chrome"
                >
                  {item.label}
                </FeatureLink>
              ))}
              <span className="border-t border-line -mx-2" />
            </div>
          ))}
          {mainLinks}
        </nav>
      )}
    </header>
  );
}
