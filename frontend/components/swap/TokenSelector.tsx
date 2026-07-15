"use client";

import { useState, useRef, useEffect } from "react";
import { formatUnits } from "viem";
import { ChainUiConfig } from "@/config/chains";
import { useTokenList, TokenListEntry } from "@/hooks/useTokenList";
import { useTokenBalance } from "@/hooks/useTokenBalance";
import { TokenIcon } from "@/components/swap/TokenIcon";

export function TokenSelector({
  chain,
  value,
  onSelect,
}: {
  chain: ChainUiConfig | undefined;
  value: TokenListEntry | null;
  onSelect: (t: TokenListEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { tokens, search, setSearch, isResolving } = useTokenList(chain);
  const balance = useTokenBalance(value);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  return (
    <div className="relative inline-flex flex-col items-end" ref={wrapperRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 bg-bg-2 border border-line rounded-full px-3 py-1.5 hover:border-gold font-mono text-sm"
      >
        <TokenIcon token={value} size={20} />
        <span>{value?.symbol ?? "Select"}</span>
        <span className="text-muted text-xs">▾</span>
      </button>

      {value && (
        <p className="text-xs text-muted mt-1 text-right">
          Balance: {formatUnits(balance, value.decimals)} {value.symbol}
        </p>
      )}

      {open && (
        <div className="absolute z-20 top-10 right-0 w-72 max-h-80 overflow-y-auto rounded-xl border border-line bg-panel shadow-panel p-3 text-left">
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, symbol, or paste address"
            className="w-full bg-bg-2 border border-line rounded-lg px-3 py-2 text-sm mb-2 outline-none"
          />

          {isResolving && <p className="text-xs text-muted px-2 py-1">Looking up contract…</p>}

          <div className="space-y-1">
            {tokens.map((t) => (
              <button
                key={t.address}
                onClick={() => { onSelect(t); setOpen(false); setSearch(""); }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left"
              >
                <TokenIcon token={t} size={20} />
                <div>
                  <div className="text-sm font-mono">{t.symbol}</div>
                  <div className="text-xs text-muted">{t.name}</div>
                </div>
              </button>
            ))}
            {tokens.length === 0 && !isResolving && <p className="text-xs text-muted p-2">No tokens found.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
