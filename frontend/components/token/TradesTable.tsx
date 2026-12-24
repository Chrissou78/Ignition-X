// components/token/TradesTable.tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, ChevronLeft, ChevronRight, ArrowUp, ArrowDown, ListFilter, X } from "lucide-react";
import { useTradesHistory, TradeRow } from "@/hooks/useTradesHistory";
import { useTradesWithOwn } from "@/hooks/useOwnActivity";
import { ChainUiConfig } from "@/config/chains";
import { DUST_TRADE_ETH_THRESHOLD } from "@/lib/launchConstants";
import { SkeletonRows } from "@/components/ui/Skeleton";
import { CopyIconButton } from "@/components/CopyableAddress";
import { tradeOrderValue } from "@/lib/chainOrder";
import { formatUsdPrice } from "@/lib/format";
import { StatsSnapshotButton, SnapshotData, shortWallet } from "@/components/token/StatsSnapshot";

// Implied per-token price at the moment of this trade — derived from the
// row's own amounts (ethAmount / tokenAmount), not a separate fetch. Burns
// have no ETH leg, so there's no price to show for them.
function tradePriceEth(t: TradeRow): number | null {
  if (t.ethAmount === null || t.tokenAmount === 0) return null;
  return t.ethAmount / t.tokenAmount;
}

const TYPE_STYLE: Record<string, string> = {
  buy: "text-green-lite",
  sell: "text-red-400",
  burn: "text-burn",
};

function shortAddr(addr: string | null | undefined) {
  if (!addr) return "—";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

const PAGE_SIZE = 50;

// A V2 trade's pair-token amount in that token's own precision: a 6-decimal stablecoin reads in cents, an
// 18- or 8-decimal token (ETH, cbBTC) keeps enough places that a small trade is not shown as 0.
function formatPairAmount(n: number, decimals: number): string {
  if (decimals <= 6) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0.01 ? n.toFixed(6) : n.toFixed(4);
}

type SortKey = "type" | "wallet" | "tokenAmount" | "price" | "ethAmount" | "timestamp";
type SortDir = "asc" | "desc";

function sortValue(t: TradeRow, key: SortKey): string | number {
  switch (key) {
    case "type": return t.type;
    case "wallet": return t.wallet?.toLowerCase() ?? "";
    case "tokenAmount": return t.tokenAmount;
    case "price": return tradePriceEth(t) ?? -1;
    case "ethAmount": return t.ethAmount ?? -1;
    // Block number + log index, not the timestamp — two trades one block
    // apart routinely share a timestamp. See lib/chainOrder.ts.
    case "timestamp": return tradeOrderValue(t);
  }
}

function SortableHeader({
  label, sortKey, active, dir, onClick, align = "left",
}: {
  label: string;
  sortKey: SortKey;
  active: boolean;
  dir: SortDir;
  onClick: (key: SortKey) => void;
  align?: "left" | "right";
}) {
  return (
    <th className={`py-2 ${align === "right" ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => onClick(sortKey)}
        className={`inline-flex items-center gap-1 hover:text-cream transition-colors ${active ? "text-cream" : ""}`}
      >
        {label}
        {active && (dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </button>
    </th>
  );
}

function PnlCell({
  label, eth, usd, tone, signed, unit,
}: {
  label: string;
  eth: number;
  usd?: number;
  tone: string;
  signed?: boolean;
  unit: string;
}) {
  // Sign is rendered explicitly and the magnitude taken as absolute, so a
  // negative net reads "-$500" rather than "$-500" (or, worse, losing the
  // minus entirely) and the ETH line never doubles it up as "--0.5".
  const sign = signed ? (eth > 0 ? "+" : eth < 0 ? "-" : "") : "";
  const abs = Math.abs(eth);
  return (
    <div>
      <div className="text-[10px] text-muted">{label}</div>
      <div className={`font-mono font-bold ${tone}`}>
        {usd !== undefined
          ? `${sign}$${(abs * usd).toLocaleString("en-US", { maximumFractionDigits: 2 })}`
          : `${sign}${abs.toFixed(4)} ${unit}`}
      </div>
      {usd !== undefined && (
        <div className="text-[10px] text-muted font-mono">
          {sign}
          {abs.toFixed(4)} {unit}
        </div>
      )}
    </div>
  );
}

/** The token-quantity counterpart to PnlCell. Same shape, no currency. */
function QtyCell({
  label, amount, symbol, tone, signed, sub,
}: {
  label: string;
  amount: number;
  symbol: string;
  tone: string;
  signed?: boolean;
  sub?: string;
}) {
  const sign = signed ? (amount > 0 ? "+" : amount < 0 ? "-" : "") : "";
  const abs = Math.abs(amount);
  return (
    <div>
      <div className="text-[10px] text-muted">{label}</div>
      <div className={`font-mono font-bold ${tone}`}>
        {sign}
        {abs.toLocaleString("en-US", { maximumFractionDigits: 2 })}
      </div>
      <div className="text-[10px] text-muted font-mono">{sub ?? symbol}</div>
    </div>
  );
}

export function TradesTable({
  chain,
  launchId,
  projectTokenIsToken0,
  symbol,
  wethUsdPrice,
  v2,
  tokenAddress,
}: {
  chain: ChainUiConfig;
  launchId: number;
  projectTokenIsToken0: boolean;
  symbol: string;
  // Only used to price the per-wallet PnL summary below. Undefined until
  // the ETH/USD rate loads, in which case the summary shows ETH only
  // rather than blocking on it.
  wethUsdPrice?: number;
  // Set for an Ignition X V2 launch: its swaps are read as V4 trades, the money column is in the pair's own
  // token (with its decimals, never "ETH" for a USDG or cbBTC pair), and a snipe-tax column is added. The PnL
  // summary stays in ETH value, which every V2 swap row carries.
  v2?: { pairSymbol: string; pairDecimals: number; tokenIsCurrency0: boolean };
  // The launched token: the connected wallet's own trades on it are listed from their receipts until indexed.
  tokenAddress?: string;
}) {
  const { data: indexedTrades, isLoading: indexedLoading } = useTradesHistory(
    chain,
    launchId,
    projectTokenIsToken0,
    v2 ? { tokenIsCurrency0: v2.tokenIsCurrency0, pairDecimals: v2.pairDecimals } : undefined
  );
  const trades = useTradesWithOwn(indexedTrades, chain.chainId, tokenAddress);
  const isLoading = indexedLoading && trades === undefined;
  const [hideMicro, setHideMicro] = useState(true);
  const [walletFilter, setWalletFilter] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("timestamp");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [page, setPage] = useState(0);

  const handleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "timestamp" ? "desc" : "asc");
    }
  };

  // Toggling a filter/sort (or the underlying trade list itself refreshing)
  // can easily leave `page` pointing past the new, shorter result set —
  // reset back to the first page rather than render an empty page.
  useEffect(() => {
    setPage(0);
  }, [hideMicro, walletFilter, launchId]);

  // Every hook must run on every render — the early returns below (loading/
  // empty states) come AFTER this, not before, so this can't turn into the
  // "rendered fewer hooks than expected" crash a conditional useMemo would.
  const walletNeedle = walletFilter.trim().toLowerCase();
  const sortedTrades = useMemo(() => {
    const source = trades ?? [];
    // Burns have no ETH leg (ethAmount === null) — always kept regardless of
    // the toggle, only actual swaps get judged against the dust threshold.
    const dustFiltered = hideMicro
      ? source.filter((t) => t.ethAmount === null || t.ethAmount >= DUST_TRADE_ETH_THRESHOLD)
      : source;
    const filtered = walletNeedle
      ? dustFiltered.filter((t) => t.wallet?.toLowerCase().includes(walletNeedle))
      : dustFiltered;
    const copy = [...filtered];
    copy.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [trades, hideMicro, walletNeedle, sortKey, sortDir]);

  // Per-wallet PnL, shown only while a wallet filter is active. Deliberately
  // computed off `sortedTrades` — the exact rows the table is showing — so
  // the numbers always reconcile with what's on screen, including the
  // hide-micro-trades toggle. Burns carry no ETH leg (ethAmount === null)
  // and are skipped: they move tokens without money changing hands.
  //
  // NOT a cost-basis PnL: it's cash in vs cash out on THIS pair only. A
  // wallet still holding tokens shows a negative net, which is correct for
  // "money spent vs money taken back out" and is what the label says.
  const walletPnl = useMemo(() => {
    if (!walletNeedle) return null;
    let ethIn = 0; // ETH the wallet SPENT buying
    let ethOut = 0; // ETH the wallet RECEIVED selling
    let buys = 0;
    let sells = 0;
    // Token quantities move on burns too, unlike the ETH legs — a burn takes
    // tokens out of the wallet with no money changing hands, so it belongs in
    // the quantity total and not in the cash one.
    let tokensIn = 0;
    let tokensOut = 0;
    let tokensBurned = 0;
    let burns = 0;
    for (const t of sortedTrades) {
      if (t.type === "burn") { tokensBurned += t.tokenAmount; burns++; continue; }
      if (t.ethAmount === null) continue;
      if (t.type === "buy") { ethIn += t.ethAmount; tokensIn += t.tokenAmount; buys++; }
      else if (t.type === "sell") { ethOut += t.ethAmount; tokensOut += t.tokenAmount; sells++; }
    }
    if (buys === 0 && sells === 0 && burns === 0) return null;
    return {
      ethIn, ethOut, net: ethOut - ethIn, buys, sells,
      tokensIn, tokensOut, tokensBurned, burns,
      // What the TRADES account for. Not the wallet's balance: a plain
      // transfer, an airdrop, a disperse or a stake moves tokens without
      // producing a swap, and none of those appear here. The caption says so.
      tokensNet: tokensIn - tokensOut - tokensBurned,
    };
  }, [sortedTrades, walletNeedle]);

  // Derived from walletPnl itself rather than recomputed, so the card and the
  // panel cannot drift apart.
  const snapshotData: SnapshotData | null = useMemo(() => {
    if (!walletPnl || !walletNeedle) return null;
    const usd = (eth: number) =>
      wethUsdPrice !== undefined
        ? `$${Math.abs(eth * wethUsdPrice).toLocaleString("en-US", { maximumFractionDigits: 2 })}`
        : `${Math.abs(eth).toFixed(4)} ${chain.nativeCurrencyLabel}`;
    const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    const sign = walletPnl.net > 0 ? "+" : walletPnl.net < 0 ? "-" : "";

    return {
      title: `$${symbol}`,
      subtitle: shortWallet(walletNeedle),
      note:
        `${walletPnl.buys} buy${walletPnl.buys === 1 ? "" : "s"} · ` +
        `${walletPnl.sells} sell${walletPnl.sells === 1 ? "" : "s"}` +
        (walletPnl.burns > 0 ? ` · ${walletPnl.burns} burn${walletPnl.burns === 1 ? "" : "s"}` : ""),
      filename: `${symbol}-${shortWallet(walletNeedle)}`,
      rows: [
        [
          { label: "In (bought)", value: usd(walletPnl.ethIn), sub: `${walletPnl.ethIn.toFixed(4)} ${chain.nativeCurrencyLabel}`, tone: "down" as const },
          { label: "Out (sold)", value: usd(walletPnl.ethOut), sub: `${walletPnl.ethOut.toFixed(4)} ${chain.nativeCurrencyLabel}`, tone: "up" as const },
          {
            label: "Net",
            value: `${sign}${usd(walletPnl.net)}`,
            sub: `${sign}${Math.abs(walletPnl.net).toFixed(4)} ${chain.nativeCurrencyLabel}`,
            tone: walletPnl.net >= 0 ? ("up" as const) : ("down" as const),
          },
        ],
        [
          { label: "Tokens bought", value: qty(walletPnl.tokensIn), sub: symbol, tone: "up" as const },
          { label: "Tokens sold", value: qty(walletPnl.tokensOut), sub: symbol, tone: "down" as const },
          {
            label: "Still held (from trades)",
            value: qty(walletPnl.tokensNet),
            sub: walletPnl.tokensBurned > 0 ? `${symbol} · ${qty(walletPnl.tokensBurned)} burned` : symbol,
          },
        ],
      ],
    };
  }, [walletPnl, walletNeedle, symbol, wethUsdPrice, chain.nativeCurrencyLabel]);

  if (isLoading) return <SkeletonRows rows={5} />;
  if (!trades || trades.length === 0) return <p className="text-muted text-sm">No activity yet.</p>;

  const hiddenCount = hideMicro
    ? trades.length - trades.filter((t) => t.ethAmount === null || t.ethAmount >= DUST_TRADE_ETH_THRESHOLD).length
    : 0;

  const pageCount = Math.max(1, Math.ceil(sortedTrades.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleTrades = sortedTrades.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE);

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
        <span className="text-xs text-muted">
          {sortedTrades.length.toLocaleString()} trade{sortedTrades.length === 1 ? "" : "s"}
        </span>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative">
            <input
              type="text"
              value={walletFilter}
              onChange={(e) => setWalletFilter(e.target.value)}
              placeholder="Filter by wallet…"
              className="text-xs bg-transparent border border-line rounded-md pl-2 pr-6 py-1 outline-none focus:border-silver transition-colors w-36"
            />
            {walletFilter && (
              <button
                type="button"
                onClick={() => setWalletFilter("")}
                title="Clear filter"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-red-400 transition-colors"
              >
                <X size={12} />
              </button>
            )}
          </div>
          <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideMicro}
              onChange={(e) => setHideMicro(e.target.checked)}
              className="accent-silver"
            />
            Hide micro trades{hiddenCount > 0 && ` (${hiddenCount} hidden)`}
          </label>
        </div>
      </div>

      {walletPnl && (
        <div className="mb-3 rounded-panel border border-line bg-grad-panel p-3">
          <div className="flex items-start justify-between gap-3 mb-2">
            <div className="text-[10px] uppercase tracking-wide text-muted font-bold">
              This wallet on ${symbol} · {walletPnl.buys} buy{walletPnl.buys === 1 ? "" : "s"} ·{" "}
              {walletPnl.sells} sell{walletPnl.sells === 1 ? "" : "s"}
              {walletPnl.burns > 0 && ` · ${walletPnl.burns} burn${walletPnl.burns === 1 ? "" : "s"}`}
            </div>
            <StatsSnapshotButton data={snapshotData} />
          </div>

          {/* Money first, then quantity. Two rows on the same three columns so
              in / out / net line up vertically and each pair reads together. */}
          <div className="grid grid-cols-3 gap-3 text-sm">
            <PnlCell label="In (bought)" eth={walletPnl.ethIn} usd={wethUsdPrice} tone="text-down" unit={chain.nativeCurrencyLabel} />
            <PnlCell label="Out (sold)" eth={walletPnl.ethOut} usd={wethUsdPrice} tone="text-green" unit={chain.nativeCurrencyLabel} />
            <PnlCell label="Net" eth={walletPnl.net} usd={wethUsdPrice} tone={walletPnl.net >= 0 ? "text-green" : "text-down"} signed unit={chain.nativeCurrencyLabel} />
          </div>

          <div className="grid grid-cols-3 gap-3 text-sm mt-3 pt-3 border-t border-line/60">
            <QtyCell label="Tokens bought" amount={walletPnl.tokensIn} symbol={symbol} tone="text-green" />
            <QtyCell label="Tokens sold" amount={walletPnl.tokensOut} symbol={symbol} tone="text-down" />
            <QtyCell
              label="Still held (from trades)"
              amount={walletPnl.tokensNet}
              symbol={symbol}
              tone={walletPnl.tokensNet > 0 ? "text-cream" : "text-muted"}
              sub={
                walletPnl.tokensBurned > 0
                  ? `${symbol} · ${walletPnl.tokensBurned.toLocaleString("en-US", { maximumFractionDigits: 2 })} burned`
                  : symbol
              }
            />
          </div>

          <p className="text-[10px] text-muted mt-2">
            Cash in vs cash out on this pair only — not a cost-basis PnL. Still holding tokens? The net stays
            negative until they&rsquo;re sold.
          </p>
          <p className="text-[10px] text-muted mt-1">
            &ldquo;Still held&rdquo; is bought minus sold minus burned, from the trades listed here — <b>not</b> the
            wallet&rsquo;s balance. Tokens moved by a plain transfer, an airdrop or a stake never produce a trade, so
            they are invisible to this figure.
          </p>
        </div>
      )}
      <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-muted text-xs border-b border-line">
          <SortableHeader label="Type" sortKey="type" active={sortKey === "type"} dir={sortDir} onClick={handleSort} />
          <SortableHeader label="Wallet" sortKey="wallet" active={sortKey === "wallet"} dir={sortDir} onClick={handleSort} />
          <SortableHeader label={`${symbol} Amount`} sortKey="tokenAmount" active={sortKey === "tokenAmount"} dir={sortDir} onClick={handleSort} align="right" />
          <SortableHeader label={wethUsdPrice ? "Price ($)" : `Price (${chain.nativeCurrencyLabel})`} sortKey="price" active={sortKey === "price"} dir={sortDir} onClick={handleSort} align="right" />
          <SortableHeader label={v2 ? v2.pairSymbol : chain.nativeCurrencyLabel} sortKey="ethAmount" active={sortKey === "ethAmount"} dir={sortDir} onClick={handleSort} align="right" />
          {v2 && <th className="py-2 text-right" title="Tokens a buy in a launch's first three seconds paid as snipe tax">Snipe tax</th>}
          <SortableHeader label="Time" sortKey="timestamp" active={sortKey === "timestamp"} dir={sortDir} onClick={handleSort} align="right" />
          <th className="py-2 text-right">Tx</th>
        </tr>
      </thead>
      <tbody>
        {visibleTrades.length === 0 ? (
          <tr><td colSpan={v2 ? 8 : 7} className="py-4 text-center text-muted text-sm">No trades match this wallet.</td></tr>
        ) : visibleTrades.map((t, i) => (
          <tr key={i} className="border-b border-line/50">
            <td className={`py-2 font-bold ${TYPE_STYLE[t.type]}`}>
              {t.type === "burn" && t.source === "auto_claim" && v2 ? (
                <span
                  className="inline-flex items-center gap-1"
                  title="Bought back with this launch's fees by the Ignition X fee escrow and burned — not a holder-initiated burn."
                >
                  Buy-back burn
                  <span className="text-[10px] font-normal text-muted border border-line rounded-full px-1.5 py-px normal-case">
                    platform
                  </span>
                </span>
              ) : t.type === "burn" && t.source === "auto_claim" ? (
                <span
                  className="inline-flex items-center gap-1"
                  title="Automatic burn from this token's LP trading fees, via FeeLocker's collectAndDistribute — not a holder-initiated burn."
                >
                  Fee Burn
                  <span className="text-[10px] font-normal text-muted border border-line rounded-full px-1.5 py-px normal-case">
                    platform
                  </span>
                </span>
              ) : (
                <span className="capitalize">{t.type}</span>
              )}
            </td>
            <td className="py-2 font-mono text-muted">
              {t.type === "burn" && t.source === "auto_claim" ? (
                <span title={t.wallet}>{v2 ? "Fee escrow" : "FeeLocker"}</span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  {shortAddr(t.wallet)}
                  {t.wallet && <CopyIconButton value={t.wallet} title="Copy wallet address" />}
                  {t.wallet && (
                    <button
                      type="button"
                      onClick={() => setWalletFilter(t.wallet!)}
                      title="Filter trades by this wallet"
                      className={`inline-flex items-center transition-colors ${
                        walletNeedle === t.wallet.toLowerCase() ? "text-ignite" : "text-muted hover:text-chrome"
                      }`}
                    >
                      <ListFilter size={11} />
                    </button>
                  )}
                </span>
              )}
            </td>
            <td className="py-2 text-right font-mono">{t.tokenAmount.toLocaleString("en-US", { maximumFractionDigits: 2 })}</td>
            <td className="py-2 text-right font-mono text-muted">
              {(() => {
                const p = tradePriceEth(t);
                if (p === null) return "—";
                const inEth = p < 0.001 ? p.toExponential(3) : p.toFixed(6);
                // Falls back to ETH rather than printing a dollar figure built
                // on a rate that has not arrived yet.
                if (!wethUsdPrice) return inEth;
                return (
                  <span
                    title={`${inEth} ${chain.nativeCurrencyLabel} — converted at the current rate of $${wethUsdPrice.toLocaleString()}/${chain.nativeCurrencyLabel}, not the rate at the time of the trade`}
                  >
                    {formatUsdPrice(p * wethUsdPrice)}
                  </span>
                );
              })()}
            </td>
            {v2 ? (
              <td className="py-2 text-right font-mono text-muted" title={t.ethAmount !== null ? `≈ ${t.ethAmount.toFixed(6)} ${chain.nativeCurrencyLabel}` : undefined}>
                {t.pairAmount !== undefined ? formatPairAmount(t.pairAmount, v2.pairDecimals) : "—"}
              </td>
            ) : (
              <td className="py-2 text-right font-mono text-muted">{t.ethAmount !== null ? t.ethAmount.toFixed(4) : "—"}</td>
            )}
            {v2 && (
              <td className="py-2 text-right font-mono text-muted">
                {t.snipeTaxTokens ? (
                  <span className="text-down">{t.snipeTaxTokens.toLocaleString("en-US", { maximumFractionDigits: 0 })}</span>
                ) : (
                  "—"
                )}
              </td>
            )}
            <td className="py-2 text-right text-muted text-xs whitespace-nowrap" title={`${new Date(t.timestamp).toLocaleString()} · block ${t.blockNumber ?? "?"}`}>
              {/* Date AND time — a bare time is ambiguous the moment the
                  list spans more than one day, which it almost always does.
                  Seconds included: without them two trades a block apart look
                  identically timed, which reads as a sorting bug. */}
              {new Date(t.timestamp).toLocaleDateString(undefined, { day: "2-digit", month: "short" })}{" "}
              <span className="text-cream/70">
                {new Date(t.timestamp).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
              </span>
            </td>
            <td className="py-2 text-right">
              <a
                href={`${chain.explorerUrl}/tx/${t.txHash}`}
                target="_blank"
                rel="noreferrer"
                className="text-silver text-xs hover:text-chrome hover:underline inline-flex"
              >
                <ExternalLink size={13} />
              </a>
            </td>
          </tr>
        ))}
      </tbody>
      </table>

      {pageCount > 1 && (
        <div className="flex items-center justify-between mt-3 text-xs text-muted">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={currentPage === 0}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line hover:border-silver hover:text-chrome disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted transition-colors"
          >
            <ChevronLeft size={13} /> Prev
          </button>
          <span>
            Page {currentPage + 1} of {pageCount}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            disabled={currentPage === pageCount - 1}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-line hover:border-silver hover:text-chrome disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted transition-colors"
          >
            Next <ChevronRight size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
