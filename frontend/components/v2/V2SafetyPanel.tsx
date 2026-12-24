"use client";

import { useEffect, useState } from "react";
import { ExternalLink, ShieldCheck } from "lucide-react";
import type { LaunchRow } from "@/lib/api";
import { ChainUiConfig } from "@/config/chains";
import { DEST, type Dest } from "@/lib/v2/createParams";
import { summarizeSafety, type V2Safety } from "@/lib/v2/tokenPage";
import { destLabel } from "@/components/v2/DestinationChoice";
import { useV2Safety } from "@/hooks/v2/useV2Safety";
import { Skeleton } from "@/components/ui/Skeleton";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const tokens = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const pct = (n: number) => `${n < 0.01 && n > 0 ? "<0.01" : n.toFixed(2)}%`;
const pairAmt = (n: number, decimals: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: decimals <= 6 ? 2 : n < 0.01 ? 6 : 4 });
const when = (d: Date) => d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-2 border-b border-line/50 last:border-0">
      <div className="text-[10px] uppercase tracking-wide text-muted font-bold mb-0.5">{label}</div>
      <div className="text-xs text-cream/90 leading-relaxed">{children}</div>
    </div>
  );
}

/// What a buyer should know about a V2 launch before trading it, all from the chain's own record: where every
/// fee goes, the creator's first buy, who was whitelisted and what they bought while everyone else paid the
/// snipe tax, how much snipe tax was collected, and whether the launch is still hidden from lists. Presentational,
/// so the dev preview can render it with fixture data.
export function V2SafetyPanelView({
  row,
  chain,
  safety,
  loading = false,
}: {
  row: LaunchRow;
  chain: ChainUiConfig;
  safety: V2Safety | null;
  loading?: boolean;
}) {
  const pairSymbol = row.pair_symbol ?? chain.nativeCurrencyLabel;
  const pairDecimals = row.pair_decimals ?? 18;
  const taxBps = row.creator_tax_bps ?? 0;
  const baseDest = destLabel((row.base_dest ?? DEST.Stakers) as Dest);
  const taxDest = destLabel((row.tax_dest ?? DEST.Creator) as Dest);

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4">
      <h3 className="text-sm font-bold text-muted mb-2 inline-flex items-center gap-1.5">
        <ShieldCheck size={14} className="text-ignite" /> Launch safety
      </h3>

      <Row label="Fees on every trade">
        {(100 + taxBps) / 100}% of each trade, in {pairSymbol}: 0.5% to the platform, 0.5% to {baseDest}
        {taxBps > 0 ? <>, and a {taxBps / 100}% creator tax to {taxDest}</> : <>, and no creator tax</>}. Fixed at launch.
      </Row>

      <Row label="Liquidity">
        The whole supply was put into its Uniswap V4 pool at launch and is locked there for good: nobody, including the
        creator, can remove it.
      </Row>

      <Row label="Creator's first buy">
        {safety?.firstBuy ? (
          <>
            {pairAmt(safety.firstBuy.pairAmount, pairDecimals)} {pairSymbol} for {tokens(safety.firstBuy.tokens)} {row.symbol} (
            {pct(safety.firstBuy.percentOfSupply)} of supply), bought in the launch transaction itself, so no one could buy
            before it. It pays the fee but not the snipe tax.
          </>
        ) : (
          <>None: the creator did not buy in the launch transaction.</>
        )}
      </Row>

      <Row label="Snipe tax">
        Buys in the first three seconds keep only 1%, 34% and 67% of their tokens (99%, 66%, 33% tax).{" "}
        {loading ? (
          <Skeleton className="inline-block h-3 w-24 align-middle" />
        ) : safety && safety.snipeTaxedBuys > 0 ? (
          <>
            Collected: <b className="text-cream">{tokens(safety.snipeTaxTokens)} {row.symbol}</b> ({pct(safety.snipeTaxPercentOfSupply)} of supply)
            from {safety.snipeTaxedBuys} buy{safety.snipeTaxedBuys === 1 ? "" : "s"}.
          </>
        ) : (
          <>No buy has paid it.</>
        )}
      </Row>

      <Row label={`Whitelist (${safety ? safety.whitelist.length : "…"})`}>
        <p className="mb-1.5">
          Whitelisted wallets do not pay the snipe tax. <b className="text-cream">A whitelisted wallet can buy for others</b>,
          so what it bought in the first three seconds may not be its own and can end up with the creator or anyone else.
        </p>
        {loading ? (
          <Skeleton className="h-3 w-40" />
        ) : !safety || safety.whitelist.length === 0 ? (
          <p className="text-muted">No wallets were whitelisted.</p>
        ) : (
          <ul className="space-y-1">
            {safety.whitelist.map((w) => (
              <li key={w.wallet} className="flex justify-between gap-2 font-mono text-[11px]">
                <a
                  href={`${chain.explorerUrl}/address/${w.wallet}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-chrome inline-flex items-center gap-1 text-muted"
                >
                  {short(w.wallet)} <ExternalLink size={10} />
                </a>
                <span className="text-right">
                  {w.buys === 0 ? (
                    <span className="text-muted">no buys in the first 3 s</span>
                  ) : (
                    <>
                      {tokens(w.tokens)} {row.symbol} ({pct(w.percentOfSupply)}) for {pairAmt(w.pairPaid, pairDecimals)} {pairSymbol}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Row>

      <Row label="Stealth">
        {safety?.stealth ? (
          safety.stealth.active ? (
            <>Hidden from lists until {when(safety.stealth.until)}. The token&rsquo;s own page and trading work already.</>
          ) : (
            <>Was hidden from lists until {when(safety.stealth.until)}.</>
          )
        ) : (
          <>None: listed from launch.</>
        )}
      </Row>
    </div>
  );
}

/// The safety panel for a live V2 launch: its whitelist and first-seconds trades read from the database.
export function V2SafetyPanel({ row, chain }: { row: LaunchRow; chain: ChainUiConfig }) {
  const { data, isLoading } = useV2Safety(chain, row);
  // Stealth flips from active to over on its own, so the panel re-reads the clock once a minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const safety = summarizeSafety(row, data?.whitelist ?? [], data?.earlySwaps ?? [], now);
  return <V2SafetyPanelView row={row} chain={chain} safety={safety} loading={isLoading} />;
}
