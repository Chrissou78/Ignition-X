// The launch's terms and what it costs, next to the Launch button so the
// number a creator signs for is the last thing they read before signing.
// The first four rows are the same for every launch except the fee mode;
// the rest are this launch's money.
import { formatEther } from "viem";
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
