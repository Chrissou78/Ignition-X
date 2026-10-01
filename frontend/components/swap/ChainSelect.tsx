"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import type { ExtendedChain } from "@lifi/types";

function ChainIcon({ chain, size = 20 }: { chain: { name: string; logoURI?: string } | null | undefined; size?: number }) {
  const [errored, setErrored] = useState(false);
  useEffect(() => setErrored(false), [chain?.name]);

  if (!chain || errored || !chain.logoURI) {
    return (
      <div
        className="rounded-full bg-bg-2 flex items-center justify-center text-[10px] font-bold text-muted shrink-0"
        style={{ width: size, height: size }}
      >
        {chain?.name?.[0]?.toUpperCase() ?? "?"}
      </div>
    );
  }

  return (
    <img
      src={chain.logoURI}
      onError={() => setErrored(true)}
      className="rounded-full bg-bg-2 object-cover shrink-0"
      style={{ width: size, height: size }}
      alt={chain.name}
    />
  );
}

export function ChainSelect({
  chains,
  value,
  onSelect,
}: {
  chains: ExtendedChain[];
  value: ExtendedChain | undefined;
  onSelect: (chain: ExtendedChain) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuRect, setMenuRect] = useState({ top: 0, left: 0, width: 280 });

  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = e.target as Node;
      const inWrapper = wrapperRef.current?.contains(target);
      const inMenu = menuRef.current?.contains(target);
      if (!inWrapper && !inMenu) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  useEffect(() => {
    if (!open || !triggerRef.current) return;
    const margin = 16;
    const update = () => {
      const rect = triggerRef.current!.getBoundingClientRect();
      const width = Math.min(280, window.innerWidth - margin * 2);
      const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
      setMenuRect({ top: rect.bottom + 4, left, width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return chains;
    return chains.filter((c) => c.name.toLowerCase().includes(q));
  }, [chains, search]);

  const handleSelect = (c: ExtendedChain) => {
    onSelect(c);
    setOpen(false);
    setSearch("");
  };

  return (
    <div className="relative inline-flex flex-col items-end" ref={wrapperRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 bg-bg-2 border border-line rounded-full px-3 py-1.5 hover:border-silver font-mono text-sm"
      >
        <ChainIcon chain={value} size={20} />
        <span>{value?.name ?? "Select chain"}</span>
        <span className="text-muted text-xs">▾</span>
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          className="fixed z-50 max-h-96 overflow-y-auto rounded-xl border border-line bg-panel shadow-panel p-3 text-left"
          style={{ top: menuRect.top, left: menuRect.left, width: menuRect.width }}
        >
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search chains"
            className="w-full bg-bg-2 border border-line rounded-lg px-3 py-2 text-sm mb-2 outline-none"
          />
          <div className="space-y-1">
            {filtered.map((c) => (
              <button
                key={c.id}
                onClick={() => handleSelect(c)}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left"
              >
                <ChainIcon chain={c} size={20} />
                <span className="text-sm font-mono">{c.name}</span>
              </button>
            ))}
            {filtered.length === 0 && <p className="text-xs text-muted p-2">No chains found.</p>}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
