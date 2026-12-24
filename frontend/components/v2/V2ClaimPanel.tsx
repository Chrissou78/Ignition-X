"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { useAccount } from "wagmi";
import type { LaunchRow } from "@/lib/api";
import type { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { formatTokenAmount } from "@/lib/format";
import { useV2Staking } from "@/hooks/v2/useV2Staking";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/// The creator's side of a V2 launch: what the creator vault holds, a claim, and handing the vault to another
/// wallet. The vault is paid in the pair token whenever the launch's base share or creator tax goes to the
/// Creator, and only the vault's current creator can pull it out. What has accrued but not yet been paid into
/// the vault is shown by the Distribute box beside it: a payout only happens when someone distributes. The
/// hand-over is one step on chain (CreatorVaultV2.setCreator) and moves the unclaimed balance with it, so it
/// asks for a second, explicit confirmation naming the new wallet.
export function V2ClaimPanel({ row, chain }: { row: LaunchRow; chain: ChainUiConfig }) {
  const vault = useV2Staking(row, chain.chainId);
  return (
    <V2ClaimPanelView
      row={row}
      takenOver={!!row.cto_at || vault.ctoDone === true}
      claimable={vault.vaultClaimable ?? 0n}
      waiting={vault.waiting?.creator ?? 0n}
      tx={{ busy: vault.isPending, step: vault.step, error: vault.error }}
      actions={{
        claim: async () => !!(await vault.claimVault()),
        distributeAndClaim: async () => (await vault.distributeAndClaim()) ?? null,
        handOver: async (to) => !!(await vault.setVaultCreator(to)),
      }}
    />
  );
}

/// The panel without its chain reads, so the dev preview can render it with fixture data.
export function V2ClaimPanelView({
  row,
  claimable,
  waiting = 0n,
  takenOver = false,
  tx,
  actions,
}: {
  row: LaunchRow;
  claimable: bigint;
  /** The creator's share not yet in the vault: a distribution has to pay it in first. */
  waiting?: bigint;
  /** The launch was taken over by the community: its fees no longer go to the creator, but what was booked to it before is still its to claim. */
  takenOver?: boolean;
  tx: { busy: boolean; step: string | null; error: string | null };
  actions: {
    claim: () => Promise<boolean>;
    /** Null when it failed (the error is in tx.error); claimed is null when the amount could not be read back. */
    distributeAndClaim: () => Promise<{ claimed: bigint | null } | null>;
    handOver: (to: Address) => Promise<boolean>;
  };
}) {
  const { address: account } = useAccount();
  const pairSymbol = row.pair_symbol ?? "ETH";
  const pairDecimals = row.pair_decimals ?? 18;
  const fraction = Math.min(pairDecimals, 6);
  // `starting` covers the checks before the first wallet prompt, when tx has no step yet.
  const [starting, setStarting] = useState(false);
  const busy = tx.busy || starting;
  const fmt = (raw: bigint) => `${formatTokenAmount(raw, pairDecimals, fraction)} ${pairSymbol}`;

  const [to, setTo] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const target = isAddress(to.trim()) ? (getAddress(to.trim()) as Address) : null;
  const isSelf = !!target && !!account && target.toLowerCase() === account.toLowerCase();
  const isZero = !!target && target.toLowerCase() === zeroAddress;
  const targetError = to.trim() && !target ? "That is not a wallet address." : isZero ? "The zero address is refused." : isSelf ? "That is already your wallet." : null;

  const claim = async () => {
    setDone(null);
    if (await actions.claim()) setDone(`Claimed ${formatTokenAmount(claimable, pairDecimals, fraction)} ${pairSymbol}`);
  };
  const distributeAndClaim = async () => {
    setDone(null);
    setStarting(true);
    try {
      const r = await actions.distributeAndClaim();
      if (r) setDone(r.claimed === null ? "Claimed to your wallet" : `Claimed ${fmt(r.claimed)} to your wallet`);
    } finally {
      setStarting(false);
    }
  };
  const handOver = async () => {
    if (!target || targetError) return;
    setDone(null);
    if (await actions.handOver(target)) {
      setConfirming(false);
      setTo("");
      setDone(`Vault handed to ${short(target)}`);
    }
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4 space-y-4">
      <h3 className="text-sm font-bold text-muted">Creator fees</h3>
      {takenOver && (
        <p className="text-[11px] text-cream/90 leading-relaxed rounded-lg border border-gold/40 bg-gold/[0.06] px-3 py-2">
          This launch was taken over by the community; fees booked to you before the takeover are still yours to claim. New fees no longer go to the vault.
        </p>
      )}

      <div className="text-xs">
        <div className="text-muted">Claimable in the vault</div>
        <div className="font-mono text-text text-base">
          {formatTokenAmount(claimable, pairDecimals, fraction)} {pairSymbol}
        </div>
        {waiting > 0n && (
          <div className="mt-2">
            <div className="text-muted">Your share still to be distributed</div>
            <div className="font-mono text-text text-base">{fmt(waiting)}</div>
          </div>
        )}
        <p className="text-[11px] text-muted mt-1 leading-relaxed">
          {waiting > 0n
            ? `Distribute and claim pays your share into the vault and sends everything in it to your wallet. It also pays the stakers and the buy-back their shares. Your wallet asks once or twice, depending on the wallet.`
            : `Paid in ${pairSymbol}. Fees reach the vault when they are distributed, so it can read zero between distributions.`}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {waiting > 0n && (
          <Button variant="gold" onClick={distributeAndClaim} disabled={busy}>
            {tx.step === "Distribute (1 of 2)"
              ? "Distributing… (1 of 2)"
              : tx.step === "Claim (2 of 2)"
                ? "Claiming… (2 of 2)"
                : starting
                  ? "Confirm in your wallet…"
                  : "Distribute and claim"}
          </Button>
        )}
        {(waiting === 0n || claimable > 0n) && (
          <Button variant={waiting > 0n ? "ghost" : "gold"} onClick={claim} disabled={claimable === 0n || busy}>
            {busy && tx.step === "Claim creator fees" ? "Claiming…" : waiting > 0n ? "Claim vault only" : "Claim"}
          </Button>
        )}
      </div>

      <div className="border-t border-line pt-3">
        <label className="block text-xs text-muted mb-1" htmlFor={`v2-handover-${row.id}`}>Hand the vault to another wallet</label>
        <input
          id={`v2-handover-${row.id}`}
          type="text"
          value={to}
          onChange={(e) => { setTo(e.target.value); setConfirming(false); }}
          placeholder="0x…"
          disabled={busy}
          className="w-full bg-transparent border border-line rounded px-2 py-1 text-sm font-mono mb-1"
        />
        {targetError && <p className="text-red-400 text-xs mb-2">{targetError}</p>}
        {!confirming ? (
          <Button variant="ghost" onClick={() => setConfirming(true)} disabled={!target || !!targetError || busy}>
            Hand over
          </Button>
        ) : (
          <div className="rounded-lg border border-gold/40 bg-gold/[0.06] p-3 space-y-2">
            <p className="text-xs text-cream/90 leading-relaxed">
              This hands the vault, with everything unclaimed in it ({formatTokenAmount(claimable, pairDecimals, fraction)} {pairSymbol}), to{" "}
              <span className="font-mono">{target}</span>. From then on only that wallet can claim, and only it can hand the vault on. You cannot undo it.
            </p>
            <div className="flex gap-2">
              <Button variant="gold" size="sm" onClick={handOver} disabled={busy}>
                {busy && tx.step === "Hand over vault" ? "Handing over…" : "Confirm hand-over"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={busy}>Cancel</Button>
            </div>
          </div>
        )}
      </div>

      {tx.error && <p className="text-red-400 text-xs" role="alert">{tx.error}</p>}
      {done && !tx.error && (
        <p className="text-green-lite text-xs inline-flex items-center gap-1">
          <Check size={12} /> {done}
        </p>
      )}
    </div>
  );
}
