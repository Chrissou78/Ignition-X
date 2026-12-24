"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { usePathname } from "next/navigation";
import { featureForSegment, pickerChains, registryBySegment, type RegistryChain } from "@/lib/chainRegistry";
import { chainSwitchHref, currentFeatureSegment } from "@/lib/chainSwitchHref";
import { useSubdomain } from "@/lib/subdomain-context";

function ChainLogo({ chain }: { chain: RegistryChain }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={chain.logo} alt="" width={20} height={20} className="h-5 w-5 shrink-0 rounded-full" />;
}

/** The chain picker in the nav: a button with the current chain's logo and short name that opens a listbox of the
 *  mainnets (live first, then "Soon"). Choosing one goes to the same page on that chain when it is live and has it, else
 *  to its home. Only navigates; the wallet is never touched here (it is switched before a write, or from the nav hint). */
export function ChainPicker({ pageChainSlug, className = "", menuAlign = "right", compactBelowXl = false }: { pageChainSlug: string; className?: string; menuAlign?: "left" | "right"; compactBelowXl?: boolean }) {
  const subdomain = useSubdomain();
  const pathname = usePathname() ?? "";
  const options = pickerChains();
  // The page's chain is the selected one even when it is not in the list (the testnet).
  const current = registryBySegment(pageChainSlug);
  const currentFeature = featureForSegment(currentFeatureSegment(subdomain, pathname)) ?? null;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const uid = useId();
  const optionId = (i: number) => `${uid}-opt-${i}`;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) listRef.current?.focus();
  }, [open]);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  if (!current) return null;

  const openMenu = () => {
    const i = options.findIndex((c) => c.chainId === current.chainId);
    setActive(i >= 0 ? i : 0);
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const choose = (c: RegistryChain) => {
    // Already here: just close, and hand focus back to the button (the listbox that held it is unmounting).
    if (c.chainId === current.chainId) return close(true);
    setOpen(false);
    window.location.assign(chainSwitchHref(c, currentFeature, subdomain));
  };

  const onButtonKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openMenu();
    }
  };
  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + options.length) % options.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(options.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(options[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  const liveCount = options.filter((c) => c.status === "live").length;
  const renderOption = (c: RegistryChain, i: number) => {
    const selected = c.chainId === current.chainId;
    return (
      <li
        key={c.chainId}
        id={optionId(i)}
        role="option"
        aria-selected={selected}
        onPointerEnter={() => setActive(i)}
        onClick={() => choose(c)}
        className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 transition-colors ${active === i ? "bg-raise/40 text-chrome" : ""} ${
          selected ? "text-ignite" : ""
        }`}
      >
        <ChainLogo chain={c} />
        <span className="flex-1 whitespace-nowrap">{c.name}</span>
        {c.status !== "live" && <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-muted">Soon</span>}
      </li>
    );
  };

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Chain: ${current.name}. Change chain`}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={onButtonKey}
        className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1.5 text-sm font-semibold text-muted transition-colors hover:text-chrome"
      >
        <ChainLogo chain={current} />
        <span className={`whitespace-nowrap ${compactBelowXl ? "hidden xl:inline" : ""}`}>{current.shortName}</span>
        <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className={`absolute top-full z-50 pt-2 ${menuAlign === "right" ? "right-0" : "left-0"}`}>
          <ul
            ref={listRef}
            role="listbox"
            tabIndex={0}
            aria-label="Chain"
            aria-activedescendant={optionId(active)}
            onKeyDown={onListKey}
            className="max-h-[70vh] min-w-[13rem] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-panel border border-line bg-panel py-1.5 text-sm font-semibold text-muted shadow-panel outline-none"
          >
            {options.slice(0, liveCount).map((c, i) => renderOption(c, i))}
            {liveCount < options.length && (
              <li role="presentation" className="mt-1 border-t border-line">
                <ul role="group" aria-labelledby={`${uid}-soon`}>
                  <li id={`${uid}-soon`} role="presentation" className="px-3 pb-1 pt-2 text-[10px] uppercase tracking-[0.2em] text-muted/60">
                    Coming soon
                  </li>
                  {options.slice(liveCount).map((c, i) => renderOption(c, liveCount + i))}
                </ul>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
