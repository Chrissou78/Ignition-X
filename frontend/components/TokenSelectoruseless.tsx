"use client";

import { useState, useRef, useEffect } from "react";
import { useAccount, useReadContract } from "wagmi";
import { formatUnits } from "viem";
import { erc20Abi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { useTokenList, TokenListEntry } from "@/hooks/useTokenList";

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

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  return (
    <div className="relative inline-block" ref={wrapperRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 bg-bg/60 border border-line rounded-full px-3 py-1.5 font-bold text-sm text-gold-lite whitespace-nowrap"
      >
        {value ? value.symbol : "Select token"}
        <span className="text-xs opacity-60">▾</span>
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-2 w-72 max-h-80 overflow-y-auto rounded-xl border border-line bg-[#1a1208] shadow-xl z-50">
          <div className="p-2 sticky top-0 bg-[#1a1208]">
            <input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, symbol, or paste address"
              className="w-full bg-bg/60 border border-line rounded-lg px-3 py-2 text-sm outline-none"
            />
          </div>

          {isResolving && <p className="px-3 py-2 text-xs text-muted">Looking up contract…</p>}

          {tokens.length === 0 && !isResolving && (
            <p className="px-3 py-2 text-xs text-muted">No token found.</p>
          )}

          {tokens.map((t) => (
            <button
              key={t.address}
              onClick={() => {
                onSelect(t);
                setOpen(false);
                setSearch("");
              }}
              className="w-full flex items-center justify-between px-3 py-2 hover:bg-bg/50 text-left"
            >
              <span className="flex flex-col">
                <span className="text-sm font-bold text-cream">{t.symbol}</span>
                <span className="text-xs text-muted">{t.name}</span>
              </span>
              <TokenBalancePreview chain={chain} token={t} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TokenBalancePreview({ chain, token }: { chain: ChainUiConfig | undefined; token: TokenListEntry }) {
  const { address } = useAccount();
  const { data: balance } = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address && !!chain },
  });
  if (balance === undefined) return null;
  return <span className="text-xs text-muted">{formatUnits(balance as bigint, token.decimals).slice(0, 8)}</span>;
}
