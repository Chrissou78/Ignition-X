"use client";

import { useState } from "react";
import { useAccount, useBalance, useReadContracts } from "wagmi";
import { formatUnits } from "viem";
import { TokenListEntry } from "@/hooks/useTokenList";
import { erc20Abi } from "@/config/abis";

function useTokenBalance(token: TokenListEntry | null, isNative: boolean) {
  const { address } = useAccount();

  const nativeBal = useBalance({ address, query: { enabled: isNative && !!address } });

  const { data: erc20Data } = useReadContracts({
    contracts: token && !isNative
      ? [{ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [address as `0x${string}`] }]
      : [],
    query: { enabled: !isNative && !!token && !!address },
  });

  if (isNative) return nativeBal.data?.value ?? 0n;
  return (erc20Data?.[0]?.result as bigint) ?? 0n;
}

export function TokenSelector({
  tokens,
  selected,
  onSelect,
  isNative,
}: {
  tokens: TokenListEntry[];
  selected: TokenListEntry | null;
  onSelect: (t: TokenListEntry) => void;
  isNative: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const balance = useTokenBalance(selected, isNative);

  const filtered = tokens.filter(
    (t) => t.symbol.toLowerCase().includes(search.toLowerCase()) || t.name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 bg-bg-2 border border-line rounded-full px-3 py-1.5 hover:border-gold"
      >
        {selected?.logoURI && <img src={selected.logoURI} className="w-5 h-5 rounded-full" />}
        <span className="font-mono text-sm">{selected?.symbol ?? "Select"}</span>
        <span className="text-muted text-xs">▾</span>
      </button>

      {selected && (
        <p className="text-xs text-muted mt-1">
          Balance: {formatUnits(balance, selected.decimals)} {selected.symbol}
        </p>
      )}

      {open && (
        <div className="absolute z-20 top-10 left-0 w-64 bg-panel border border-line rounded-xl shadow-panel p-3">
          <input
            autoFocus
            className="w-full bg-bg-2 border border-line rounded-lg px-3 py-2 text-sm mb-2 outline-none"
            placeholder="Search name or symbol"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="max-h-64 overflow-y-auto space-y-1">
            {filtered.map((t) => (
              <button
                key={t.address}
                onClick={() => { onSelect(t); setOpen(false); setSearch(""); }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 text-left"
              >
                {t.logoURI && <img src={t.logoURI} className="w-5 h-5 rounded-full" />}
                <div>
                  <div className="text-sm font-mono">{t.symbol}</div>
                  <div className="text-xs text-muted">{t.name}</div>
                </div>
              </button>
            ))}
            {filtered.length === 0 && <p className="text-xs text-muted p-2">No tokens found.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
