// The launch's terms and what it costs, next to the Launch button so the
// number a creator signs for is the last thing they read before signing.
// The first four rows are the same for every launch except the fee mode;
// the rest are this launch's money.
import { formatEther, formatUnits } from "viem";
import { formatNumber } from "@/lib/format";

function Row({ label, children, className = "text-cream" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className={`font-mono text-right ${className}`}>{children}</span>
    </div>
  );
}

export function LaunchSummary({
  creatorFees, launchFee, firstBuyWei, predictedTokensOut, totalRequired, minWalletBalance, balance, currency,
}: {
  creatorFees: boolean;
  launchFee: bigint;
  firstBuyWei: bigint;
  predictedTokensOut: number;
  totalRequired: bigint;
  minWalletBalance: bigint;
  balance: bigint | undefined;
  currency: string;
}) {
  return (
    <div className="text-sm">
      <div className="space-y-1.5 pb-3">
        <Row label="Paired with">{currency}</Row>
        <Row label="Trade fee">1%</Row>
        <Row label="Liquidity">Locked forever</Row>
        <Row label="Fees">{creatorFees ? "To creator" : "To stakers"}</Row>
      </div>
      <div className="space-y-1.5 border-t border-line pt-3">
        <Row label="Launch fee">{formatEther(launchFee)} {currency}</Row>
        <Row label="First buy">{formatEther(firstBuyWei)} {currency}</Row>
        {predictedTokensOut > 0 && (
          <Row label="Tokens received" className="text-green-lite">≈ {formatNumber(predictedTokensOut, 0)}</Row>
        )}
      </div>
      <div className="flex justify-between gap-3 items-baseline border-t border-line mt-3 pt-3">
        <span className="text-cream font-bold">Total required</span>
        <span className="font-mono font-bold text-gold-lite text-base">{formatEther(totalRequired)} {currency}</span>
      </div>
      <div className="space-y-1.5 mt-2 text-xs">
        <Row label="Min wallet balance">{formatEther(minWalletBalance)} {currency}</Row>
        <Row label="Your balance">{balance !== undefined ? formatEther(balance) : "—"} {currency}</Row>
      </div>
    </div>
  );
}

// The V2 launch's terms and cost. The money rows are in the pair's own symbol and decimals: a USDG launch's
// first buy is USDG, paid by approval, while the creation fee is always ETH, so the total is two amounts there
// rather than one.
export interface V2SummaryValues {
  pairSymbol: string;
  pairDecimals: number;
  native: boolean;
  taxBps: number;
  baseDestLabel: string;
  taxDestLabel: string;
  stealthMinutes: number;
  whitelistCount: number;
  creationFee: bigint;
  firstBuy: bigint;
  /** The first buy's slippage tolerance in basis points; the default is 3% for an ERC-20 pair and 1% for ETH. */
  slippageBps: number;
  /** The launched token the first buy is expected to return, in raw 18-decimal units; 0n when there is none. */
  tokensOut: bigint;
  ethBalance: bigint | undefined;
  pairBalance: bigint | undefined;
  /** The chain's native currency symbol (ETH on Robinhood, HYPE on Elysium): the creation fee and gas are paid in it. */
  nativeLabel: string;
}

export function V2LaunchSummary({ v }: { v: V2SummaryValues }) {
  const pair = (n: bigint) => `${formatUnits(n, v.pairDecimals)} ${v.pairSymbol}`;
  const taxPct = v.taxBps / 100;
  const ethTotal = v.creationFee + (v.native ? v.firstBuy : 0n);
  const tokens = Number(v.tokensOut) / 1e18;
  return (
    <div className="text-sm">
      <div className="space-y-1.5 pb-3">
        <Row label="Paired with">{v.pairSymbol}</Row>
        <Row label="Trade fee">1% · 0.5% platform, 0.5% {v.baseDestLabel}</Row>
        <Row label="Creator tax">{v.taxBps === 0 ? "None" : `${taxPct}% → ${v.taxDestLabel}`}</Row>
        <Row label="Snipe tax">99% → 66% → 33% → 0, buys, 3 s</Row>
        <Row label="Stealth">{v.stealthMinutes === 0 ? "Off" : `${v.stealthMinutes} min`}</Row>
        <Row label="Whitelist">{v.whitelistCount === 0 ? "None" : `${v.whitelistCount} wallet${v.whitelistCount === 1 ? "" : "s"}`}</Row>
        <Row label="Liquidity">Locked forever</Row>
      </div>
      <div className="space-y-1.5 border-t border-line pt-3">
        <Row label="Creation fee">{formatEther(v.creationFee)} {v.nativeLabel}</Row>
        <Row label="First buy">{pair(v.firstBuy)}</Row>
        {v.tokensOut > 0n && (
          <Row label="Tokens received" className="text-green-lite">≈ {formatNumber(tokens, 0)}</Row>
        )}
        {v.firstBuy > 0n && (
          <Row label="First buy slippage">{v.slippageBps / 100}%{!v.native && " (range steps ≈2%)"}</Row>
        )}
      </div>
      <div className="flex justify-between gap-3 items-baseline border-t border-line mt-3 pt-3">
        <span className="text-cream font-bold">Total to pay</span>
        <span className="font-mono font-bold text-gold-lite text-base text-right">
          {formatEther(ethTotal)} {v.nativeLabel}
          {!v.native && v.firstBuy > 0n && <span className="block">+ {pair(v.firstBuy)}</span>}
        </span>
      </div>
      <div className="space-y-1.5 mt-2 text-xs">
        <Row label={`Your ${v.nativeLabel}`}>{v.ethBalance !== undefined ? formatEther(v.ethBalance) : "—"} {v.nativeLabel}</Row>
        {!v.native && <Row label={`Your ${v.pairSymbol}`}>{v.pairBalance !== undefined ? pair(v.pairBalance) : "—"}</Row>}
      </div>
    </div>
  );
}
