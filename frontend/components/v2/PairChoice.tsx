"use client";

// The pair a V2 launch trades against: one card per pair the factory has enabled, each with the market cap
// the launch would start at right now, in ETH. Every pair starts at about the same ETH value (the factory
// prices each range from the pair's 30-minute mean price against WETH), so the cards differ in the unit the
// token is quoted in, not in how cheap it starts.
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

export function PairChoice({
  pairs, loading, selected, onChange, disabled,
}: {
  pairs: V2PairInfo[];
  loading: boolean;
  selected: string | undefined;
  onChange: (pair: V2PairInfo) => void;
  disabled?: boolean;
}) {
  if (loading && pairs.length === 0) {
    return <p className="text-sm text-muted">Reading the pairs from the factory…</p>;
  }
  if (pairs.length === 0) {
    return <p className="text-sm text-muted">No pair is open for launches right now.</p>;
  }
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="Pair">
      {pairs.map((p) => {
        const isSelected = selected?.toLowerCase() === p.address.toLowerCase();
        // A pair whose price reference the factory cannot read at the moment refuses launches, so it cannot be
        // chosen; it comes back on its own (the hook re-reads every 30 seconds).
        const range = p.previewRange;
        return (
          <button
            key={p.address}
            type="button"
            role="radio"
            aria-checked={isSelected}
            disabled={disabled || range === null}
            onClick={() => onChange(p)}
            className={`text-left rounded-lg border px-3 py-3 transition-colors disabled:opacity-50 ${
              isSelected ? "border-ignite/70 bg-ignite/[0.08]" : "border-line hover:border-ignite/40"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <PairLogo symbol={p.symbol} />
              <div className="min-w-0">
                <div className="text-sm font-bold text-cream">{p.symbol}</div>
                <div className="text-[11px] text-muted leading-snug">
                  {range === null
                    ? "Price unavailable, try again shortly"
                    : <>Starts at ≈ <span className="font-mono text-cream">{formatNumber(range.startMarketCapEth, 3)} ETH</span> market cap</>}
                </div>
              </div>
            </div>
            {range !== null && p.symbol !== "ETH" && (
              <div className="text-[10px] text-muted mt-1.5 font-mono">
                = {formatNumber(range.startMarketCapPair, p.decimals <= 6 ? 0 : 4)} {p.symbol}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}
