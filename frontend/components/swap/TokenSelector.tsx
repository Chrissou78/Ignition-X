"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { formatUnits } from "viem";
import { ChainUiConfig } from "@/config/chains";
import { useTokenList, TokenListEntry } from "@/hooks/useTokenList";
import { useTokenBalance } from "@/hooks/useTokenBalance";
import { useTokenBalances } from "@/hooks/useTokenBalances";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { TokenIcon } from "@/components/swap/TokenIcon";

function formatAmount(n: number): string {
  if (n === 0) return "0";
  if (n < 0.0001) return n.toExponential(2);
  if (n < 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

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
  const {
    tokens, search, setSearch, isResolving,
    textSearchResults, isSearching,
    addCustomToken, removeCustomToken,
  } = useTokenList(chain);
  const balance = useTokenBalance(value, chain?.chainId);
  const balances = useTokenBalances(tokens, chain?.chainId);
  const { data: prices } = useTokenPrices(tokens);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  // Enrich every row with its balance and (best-effort) USD value, then sort:
  // held tokens first — ranked by USD value when known, otherwise by raw amount —
  // followed by everything with a zero balance in its original order.
  const enriched = useMemo(() => {
    const withData = tokens.map((t) => {
      const bal = balances[t.address.toLowerCase()] ?? 0n;
      const amountNum = Number(formatUnits(bal, t.decimals));
      const price = prices?.[t.address.toLowerCase()];
      const valueUsd = price !== undefined ? amountNum * price : undefined;
      return { ...t, balance: bal, amountNum, valueUsd };
    });

    return withData.sort((a, b) => {
      const aHas = a.balance > 0n, bHas = b.balance > 0n;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (!aHas) return 0;
      if (a.valueUsd !== undefined && b.valueUsd !== undefined) return b.valueUsd - a.valueUsd;
      if (a.valueUsd !== undefined) return -1;
      if (b.valueUsd !== undefined) return 1;
      return b.amountNum - a.amountNum;
    });
  }, [tokens, balances, prices]);

  const handleSelect = (t: TokenListEntry) => {
    // `t` here is the enriched row (balance/amountNum/valueUsd added for display).
    // Strip back down to the canonical shape before it goes into onSelect/addCustomToken —
    // otherwise the bigint `balance` field breaks JSON.stringify when persisting to localStorage.
    const clean: TokenListEntry = {
        address: t.address,
        symbol: t.symbol,
        name: t.name,
        decimals: t.decimals,
        logoURI: t.logoURI,
        isNative: t.isNative,
        isCustom: t.isCustom,
    };
    onSelect(clean);
    if (clean.isCustom) addCustomToken(clean);
    setOpen(false);
    setSearch("");
};

  return (
    <div className="relative inline-flex flex-col items-end" ref={wrapperRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 bg-bg-2 border border-line rounded-full px-3 py-1.5 hover:border-green font-mono text-sm"
      >
        <TokenIcon token={value} size={20} />
        <span>{value?.symbol ?? "Select"}</span>
        <span className="text-muted text-xs">▾</span>
      </button>

      {value && (
        <p className="text-xs text-muted mt-1 text-right">
            Balance: {formatAmount(Number(formatUnits(balance, value.decimals)))} {value.symbol}
        </p>
      )}

      {open && (
        <div className="absolute z-20 top-10 right-0 w-80 max-h-96 overflow-y-auto rounded-xl border border-line bg-panel shadow-panel p-3 text-left">
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, symbol, or paste address"
            className="w-full bg-bg-2 border border-line rounded-lg px-3 py-2 text-sm mb-2 outline-none"
          />

          {isResolving && <p className="text-xs text-muted px-2 py-1">Looking up contract…</p>}

          <div className="space-y-1">
            {enriched.map((t) => (
              <div key={t.address} className="flex items-center gap-1">
                <button
                  onClick={() => handleSelect(t)}
                  className="flex-1 flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left"
                >
                  <div className="flex items-center gap-2">
                    <TokenIcon token={t} size={20} />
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
                {t.isCustom && (
                  <button
                    onClick={(e) => { e.stopPropagation(); removeCustomToken(t.address); }}
                    className="text-muted hover:text-red-400 text-xs px-2"
                    aria-label={`Remove ${t.symbol}`}
                    title="Remove from your list"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            {enriched.length === 0 && !isResolving && <p className="text-xs text-muted p-2">No tokens found.</p>}
          </div>

          {(isSearching || textSearchResults.length > 0) && (
            <div className="mt-2 pt-2 border-t border-line">
              <p className="text-[10px] text-muted uppercase tracking-wide px-2 mb-1">Search results</p>
              {isSearching && <p className="text-xs text-muted px-2 py-1">Searching…</p>}
              {textSearchResults.map((t) => (
                <button
                  key={t.address}
                  onClick={() => setSearch(t.address)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left"
                >
                  <TokenIcon token={t} size={20} />
                  <div>
                    <div className="text-sm font-mono">{t.symbol}</div>
                    <div className="text-xs text-muted">{t.name}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
