"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { formatUnits } from "viem";
import type { Token } from "@lifi/types";
import { useLifiTokenList, balanceKey } from "@/hooks/useLifiTokenList";

function LifiTokenIcon({ token, size = 20 }: { token: Token | null | undefined; size?: number }) {
  const [errored, setErrored] = useState(false);
  useEffect(() => setErrored(false), [token?.address]);

  if (!token || errored || !token.logoURI) {
    return (
      <div
        className="rounded-full bg-bg-2 flex items-center justify-center text-[10px] font-bold text-muted shrink-0"
        style={{ width: size, height: size }}
      >
        {token?.symbol?.[0]?.toUpperCase() ?? "?"}
      </div>
    );
  }

  return (
    <img
      src={token.logoURI}
      onError={() => setErrored(true)}
      className="rounded-full bg-bg-2 object-cover shrink-0"
      style={{ width: size, height: size }}
      alt={token.symbol}
    />
  );
}

// Strips the balance/amountNum/valueUsd fields `enriched` (below) adds for
// display back off before persisting — a bigint `balance` field breaks
// JSON.stringify when pinning a token to localStorage.
function toCanonicalToken(t: Token & { balance?: bigint; amountNum?: number; valueUsd?: number }): Token {
  const { balance: _b, amountNum: _a, valueUsd: _v, ...clean } = t;
  void _b; void _a; void _v;
  return clean;
}

function formatAmount(n: number): string {
  if (n === 0) return "0";
  if (n < 0.0001) return n.toExponential(2);
  if (n < 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function LifiTokenSelect({
  chainId,
  value,
  onSelect,
  walletAddress,
}: {
  chainId: number | undefined;
  value: Token | null;
  onSelect: (t: Token) => void;
  walletAddress?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuRect, setMenuRect] = useState({ top: 0, left: 0, width: 300 });
  const { tokens, search, setSearch, isSearching, balances, balancesLoading, pinToken, unpinToken, isPinned, isDefault } =
    useLifiTokenList(chainId, walletAddress, value);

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
      const width = Math.min(300, window.innerWidth - margin * 2);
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

  // Held tokens first (ranked by USD value when LI.FI's own priceUSD is
  // available, otherwise raw amount), same convention as the same-chain
  // TokenSelector — makes what you actually hold easy to find instead of
  // buried in a long list.
  const enriched = useMemo(() => {
    return tokens
      .map((t) => {
        const bal = balances[balanceKey(t.address)] ?? 0n;
        const amountNum = Number(formatUnits(bal, t.decimals));
        const price = Number(t.priceUSD || 0);
        const valueUsd = price > 0 ? amountNum * price : undefined;
        return { ...t, balance: bal, amountNum, valueUsd };
      })
      .sort((a, b) => {
        const aHas = a.balance > 0n, bHas = b.balance > 0n;
        if (aHas !== bHas) return aHas ? -1 : 1;
        if (!aHas) return 0;
        if (a.valueUsd !== undefined && b.valueUsd !== undefined) return b.valueUsd - a.valueUsd;
        if (a.valueUsd !== undefined) return -1;
        if (b.valueUsd !== undefined) return 1;
        return b.amountNum - a.amountNum;
      });
  }, [tokens, balances]);

  const selectedBalance = value ? balances[balanceKey(value.address)] ?? 0n : 0n;
  // Distinguishes "confirmed zero" from "still fetching" — without this,
  // a wallet that genuinely holds e.g. SOL saw "Balance: 0" for however
  // long the lookup took, indistinguishable from actually having none.
  const selectedBalanceKnown = value ? balanceKey(value.address) in balances : false;

  const handleSelect = (t: Token) => {
    onSelect(t);
    setOpen(false);
    setSearch("");
  };

  return (
    <div className="relative inline-flex flex-col items-end" ref={wrapperRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 bg-bg-2 border border-line rounded-full px-3 py-1.5 hover:border-green font-mono text-sm"
        disabled={!chainId}
      >
        <LifiTokenIcon token={value} size={20} />
        <span>{value?.symbol ?? "Select"}</span>
        <span className="text-muted text-xs">▾</span>
      </button>

      {value && walletAddress && (
        <p className="text-xs text-muted mt-1 text-right">
          {selectedBalanceKnown
            ? `Balance: ${formatAmount(Number(formatUnits(selectedBalance, value.decimals)))} ${value.symbol}`
            : balancesLoading
            ? "Balance: loading…"
            : `Balance: 0 ${value.symbol}`}
        </p>
      )}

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
            placeholder="Search name or symbol"
            className="w-full bg-bg-2 border border-line rounded-lg px-3 py-2 text-sm mb-2 outline-none"
          />

          {isSearching && <p className="text-xs text-muted px-2 py-1">Searching…</p>}

          <div className="space-y-1">
            {enriched.map((t) => {
              // Anything not part of LI.FI's curated native/major/stable list
              // is a discovered contract address — offer pin/unpin instead of
              // nothing, so a token found via search doesn't require
              // re-searching every time to use it again.
              const pinnable = !isDefault(t.address);
              const pinned = isPinned(t.address);
              return (
                <div key={t.address} className="flex items-center gap-1">
                  <button
                    onClick={() => handleSelect(t)}
                    className="flex-1 flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <LifiTokenIcon token={t} size={20} />
                      <div>
                        <div className="text-sm font-mono">{t.symbol}</div>
                        <div className="text-xs text-muted">{t.name}</div>
                      </div>
                    </div>
                    {t.balance > 0n && (
                      <div className="text-right shrink-0">
                        <div className="text-xs font-mono text-cream">{formatAmount(t.amountNum)}</div>
                        {t.valueUsd !== undefined && (
                          <div className="text-[10px] text-muted">${t.valueUsd.toFixed(2)}</div>
                        )}
                      </div>
                    )}
                  </button>
                  {pinnable && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (pinned) unpinToken(t.address);
                        else pinToken(toCanonicalToken(t));
                      }}
                      className="text-muted hover:text-green-lite text-xs px-2"
                      aria-label={pinned ? `Unpin ${t.symbol}` : `Pin ${t.symbol}`}
                      title={pinned ? "Remove from your list" : "Keep in your list"}
                    >
                      {pinned ? "×" : "+"}
                    </button>
                  )}
                </div>
              );
            })}
            {tokens.length === 0 && !isSearching && (
              <p className="text-xs text-muted p-2">
                {search.trim().length >= 2 ? "No tokens found." : "Loading tokens…"}
              </p>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
