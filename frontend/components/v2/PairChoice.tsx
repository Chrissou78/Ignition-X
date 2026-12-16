"use client";

// The pair a V2 launch trades against: a dropdown of the pairs the factory has enabled, each with the market cap
// the launch would start at right now, in ETH. Every pair starts at about the same ETH value (the factory
// prices each range from the pair's 30-minute mean price against WETH), so the pairs differ in the unit the
// token is quoted in, not in how cheap it starts.
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { formatNumber } from "@/lib/format";
import type { V2PairInfo } from "@/hooks/v2/useV2Pairs";

// Only ETH has artwork in the repo; the other pairs get their symbol's first letter on a blue disc, the same
// fallback the create preview uses for a token without a logo.
export function PairLogo({ symbol, size = 36 }: { symbol: string; size?: number }) {
  if (symbol === "ETH") {
    return <img src="/icons/eth.svg" alt="" width={size} height={size} className="rounded-full" />;
  }
  return (
    <span
      className="rounded-full border border-ignite/40 bg-ignite/[0.10] text-ignite font-display font-black flex items-center justify-center shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
      aria-hidden
    >
      {symbol.charAt(0)}
    </span>
  );
}

/** One pair as a row: logo, symbol, and the market cap a launch on it would start at right now. */
function PairRow({ p, nativeLabel }: { p: V2PairInfo; nativeLabel: string }) {
  const range = p.previewRange;
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <PairLogo symbol={p.symbol} />
      <div className="min-w-0">
        <div className="text-sm font-bold text-cream">{p.symbol}</div>
        <div className="text-[11px] text-muted leading-snug">
          {range === null
            ? "Price unavailable, try again shortly"
            : <>Starts at ≈ <span className="font-mono text-cream">{formatNumber(range.startMarketCapEth, 3)} {nativeLabel}</span> market cap
                {p.symbol !== nativeLabel && <span className="font-mono"> (= {formatNumber(range.startMarketCapPair, p.decimals <= 6 ? 0 : 4)} {p.symbol})</span>}</>}
        </div>
      </div>
    </div>
  );
}

// A dropdown rather than one card per pair: the list grows as the Safe enables pairs. A pair whose price
// reference the factory cannot read at the moment refuses launches, so it cannot be chosen; it comes back on
// its own (the hook re-reads every 30 seconds).
export function PairChoice({
  pairs, loading, unreadable, retrying, onRetry, chainName, selected, onChange, disabled, nativeLabel,
}: {
  pairs: V2PairInfo[];
  loading: boolean;
  /** The factory could not be read at all, which is not the same as having no open pair. */
  unreadable: boolean;
  retrying: boolean;
  onRetry: () => void;
  chainName: string;
  selected: string | undefined;
  onChange: (pair: V2PairInfo) => void;
  disabled?: boolean;
  /** The chain's native currency symbol, the unit of the start market cap. */
  nativeLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  if (loading && pairs.length === 0) {
    return <p className="text-sm text-muted">Reading the pairs from the factory…</p>;
  }
  if (pairs.length === 0 && unreadable) {
    return (
      <div className="text-sm text-muted space-y-2" role="alert">
        <p>
          Can&apos;t reach {chainName} from your browser, so the pairs can&apos;t be loaded. The network may be busy, or
          your connection (a DNS filter, VPN or ad blocker) may be blocking it.
        </p>
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="rounded-lg border border-line px-3 py-1.5 font-bold text-cream transition-colors hover:border-ignite/40 disabled:opacity-60"
        >
          {retrying ? "Trying…" : "Try again"}
        </button>
      </div>
    );
  }
  if (pairs.length === 0) {
    return <p className="text-sm text-muted">No pair is open for launches right now.</p>;
  }
  const current = pairs.find((p) => p.address.toLowerCase() === selected?.toLowerCase());
  return (
    <div ref={rootRef} className="relative">
      <label id="pair-label" className="text-sm text-muted block mb-1">Paired token</label>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby="pair-label"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={`w-full flex items-center justify-between gap-3 rounded-lg border px-3 py-3 text-left transition-colors disabled:opacity-60 ${
          open ? "border-ignite/70 bg-ignite/[0.06]" : "border-line hover:border-ignite/40"
        }`}
      >
        {current ? <PairRow p={current} nativeLabel={nativeLabel} /> : <span className="text-sm text-muted">Choose the token your launch trades against</span>}
        <ChevronDown size={18} className={`shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open && (
        <ul
          role="listbox"
          aria-labelledby="pair-label"
          className="absolute z-20 mt-1 w-full max-h-80 overflow-auto rounded-lg border border-line bg-bg shadow-lg py-1"
        >
          {pairs.map((p) => {
            const isSelected = p.address.toLowerCase() === selected?.toLowerCase();
            const unavailable = p.previewRange === null;
            return (
              <li key={p.address} role="option" aria-selected={isSelected} aria-disabled={unavailable}>
                <button
                  type="button"
                  disabled={unavailable}
                  onClick={() => { onChange(p); setOpen(false); }}
                  className={`w-full text-left px-3 py-2.5 transition-colors disabled:opacity-50 ${
                    isSelected ? "bg-ignite/[0.10]" : "hover:bg-ignite/[0.05]"
                  }`}
                >
                  <PairRow p={p} nativeLabel={nativeLabel} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
