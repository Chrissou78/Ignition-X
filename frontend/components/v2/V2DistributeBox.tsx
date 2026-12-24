"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import type { LaunchRow } from "@/lib/api";
import type { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { formatTokenAmount } from "@/lib/format";
import { useV2Staking } from "@/hooks/v2/useV2Staking";
import { burnPayableNow, distributeBlockReason, type WaitingFees } from "@/lib/v2/staking";

/// The permissionless "Distribute fees" action. Trading fees accrue in the Ignition X hook and escrow, and nothing
/// moves until someone calls `distribute` on the escrow: it pays the launch's stakers, its creator vault and its
/// buy-back-and-burn each their share, to where the launch's destinations already say, so the caller chooses
/// nothing and anyone may press it (the caller pays the gas). The amounts shown are what a call made now would
/// pay: the escrow's booked ledger per destination plus what the hook has accrued since.
export function V2DistributeBox({ row, chain }: { row: LaunchRow; chain: ChainUiConfig }) {
  const staking = useV2Staking(row, chain.chainId);
  return (
    <V2DistributeBoxView
      row={row}
      waiting={staking.waiting}
      maxBuyback={staking.maxBuyback}
      tx={{ busy: staking.isPending, error: staking.error }}
      onDistribute={async () => !!(await staking.distribute())}
    />
  );
}

/// The box without its chain reads, so the dev preview can render it with fixture data.
export function V2DistributeBoxView({
  row,
  waiting: w,
  maxBuyback,
  tx,
  onDistribute,
}: {
  row: LaunchRow;
  waiting: WaitingFees | undefined;
  maxBuyback: bigint | undefined;
  tx: { busy: boolean; error: string | null };
  onDistribute: () => Promise<boolean>;
}) {
  const pairSymbol = row.pair_symbol ?? "ETH";
  const pairDecimals = row.pair_decimals ?? 18;
  const fraction = Math.min(pairDecimals, 6);
  const [done, setDone] = useState<string | null>(null);
  const busy = tx.busy;
  const fmt = (raw: bigint) => `${formatTokenAmount(raw, pairDecimals, fraction)} ${pairSymbol}`;

  // The buy-back burns only what it can spend in one call and not at all in the launch's first seconds.
  const burnNow = w && maxBuyback !== undefined
    ? burnPayableNow(w.burn, maxBuyback, Math.floor(new Date(row.timestamp).getTime() / 1000), Math.floor(Date.now() / 1000))
    : undefined;

  // A call that would move nothing is held back with its reason instead of costing gas.
  const blocked = w ? distributeBlockReason(w, burnNow) : null;

  const distribute = async () => {
    setDone(null);
    const creatorPaid = (w?.creator ?? 0n) > 0n;
    if (await onDistribute()) setDone(creatorPaid ? "Fees distributed. The creator's share is in the creator vault, where the creator claims it." : "Fees distributed");
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4 space-y-3">
      <h3 className="text-sm font-bold text-muted">Fees waiting to be paid out</h3>
      {!w ? (
        <p className="text-xs text-muted">Reading what is waiting…</p>
      ) : (
        <div className="grid grid-cols-3 gap-3 text-xs">
          <div>
            <div className="text-muted">Stakers</div>
            <div className="font-mono text-text">{fmt(w.stakers)}</div>
          </div>
          <div>
            <div className="text-muted">Creator</div>
            <div className="font-mono text-text">{fmt(w.creator)}</div>
          </div>
          <div>
            <div className="text-muted">Buy-back burn</div>
            <div className="font-mono text-text">{fmt(w.burn)}</div>
            {burnNow !== undefined && w.burn > 0n && burnNow < w.burn && (
              <div className="text-[10px] text-muted">{fmt(burnNow)} can be spent now, the rest in later calls</div>
            )}
          </div>
        </div>
      )}
      <p className="text-[11px] text-muted leading-relaxed">
        Anyone can press this. It pays each share to where this launch already sends it; you choose nothing, and you pay the gas.
      </p>
      <Button variant="ignite" onClick={distribute} disabled={busy || !w || blocked !== null}>
        {busy ? "Distributing…" : "Distribute fees"}
      </Button>
      {blocked && w && w.total > 0n && <p className="text-[11px] text-muted leading-relaxed">{blocked}</p>}
      {tx.error && <p className="text-red-400 text-xs" role="alert">{tx.error}</p>}
      {done && !tx.error && (
        <p className="text-green-lite text-xs inline-flex items-center gap-1">
          <Check size={12} className="shrink-0" /> {done}
        </p>
      )}
    </div>
  );
}
