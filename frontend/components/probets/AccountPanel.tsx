"use client";

// Money in, money out, and what you have riding — all in ETH.
//
// The honest part of this panel is the warning at the bottom of the deposit
// tab. PROBETS holds player funds in an ordinary wallet — there is no contract
// enforcing the balance, only a ledger the platform keeps — and anyone putting
// money in deserves to read that in plain words before they do.
import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { buildProbetsPayload } from "@/lib/probets/auth";
import { AccountView } from "@/lib/probets/types";
import { PB, panelStyle, fmtEth, fmtUsd } from "@/lib/probets/theme";
import { useNativeUsd } from "@/lib/probets/useNativeUsd";
import { DepositForm, ProbetsConfig } from "@/components/probets/DepositForm";

export function AccountPanel({
  chain,
  account,
  onChanged,
}: {
  chain: ChainUiConfig;
  account: AccountView | null;
  onChanged: () => void;
}) {
  const { address } = useAccount();
  const nativeUsd = useNativeUsd(chain);
  const [tab, setTab] = useState<"bets" | "deposit" | "withdraw">("bets");

  const { data: config } = useQuery<ProbetsConfig>({
    queryKey: ["probetsConfig"],
    queryFn: async () => (await fetch("/api/probets/config")).json(),
    staleTime: 5 * 60_000,
  });

  const balance = account?.balanceEth ?? 0;
  const openStake = (account?.bets ?? []).filter((b) => b.status === "open").reduce((s, b) => s + b.stakeEth, 0);

  return (
    <div className="rounded-panel border px-4 py-3" style={panelStyle}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-wider font-bold" style={{ color: PB.gold }}>
            Your balance
          </div>
          <div className="font-display font-black text-2xl text-white">{fmtEth(balance)}</div>
          <div className="text-[11px]" style={{ color: PB.ink }}>
            {nativeUsd ? `≈ ${fmtUsd(balance * nativeUsd)} at today's ETH price` : " "}
            {openStake > 0 ? ` · ${fmtEth(openStake)} riding on open markets` : ""}
          </div>
        </div>
        <div className="flex gap-2">
          {(["bets", "deposit", "withdraw"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className="px-3 py-1.5 rounded-full text-xs font-bold border capitalize"
              style={
                tab === t
                  ? { background: PB.orange, borderColor: PB.orange, color: PB.navyDeep }
                  : { borderColor: `${PB.gold}44`, color: PB.ink }
              }
            >
              {t === "bets" ? "My bets" : t}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3 pt-3 border-t" style={{ borderColor: `${PB.gold}22` }}>
        {tab === "bets" && <BetHistory account={account} />}
        {tab === "deposit" && (
          <>
            <DepositForm chain={chain} config={config} onChanged={onChanged} />
            <DepositHistory account={account} />
          </>
        )}
        {tab === "withdraw" && (
          <WithdrawForm chain={chain} balance={balance} account={account} wallet={address} onChanged={onChanged} />
        )}
      </div>
    </div>
  );
}

function BetHistory({ account }: { account: AccountView | null }) {
  const bets = account?.bets ?? [];
  if (bets.length === 0) return <p className="text-xs" style={{ color: PB.ink }}>No bets yet.</p>;
  return (
    <div className="space-y-1.5 max-h-72 overflow-y-auto">
      {bets.map((b) => (
        <div key={b.id} className="flex items-center justify-between gap-3 text-xs">
          <div className="min-w-0">
            <div className="text-white truncate">
              {b.outcomeLabel} <span style={{ color: PB.ink }}>— {b.question}</span>
            </div>
            <div style={{ color: PB.ink }}>{fmtEth(b.stakeEth)}</div>
          </div>
          <div className="text-right shrink-0">
            <div
              className="font-bold"
              style={{
                color: b.status === "won" ? "#4ADE80" : b.status === "lost" ? "#F87171" : b.status === "refunded" ? PB.gold : PB.ink,
              }}
            >
              {b.status === "open" ? "Open" : b.status}
            </div>
            {b.payoutEth !== null && b.status !== "lost" && (
              <div style={{ color: PB.ink }}>
                {fmtEth(b.payoutEth)}
                {b.feeEth ? ` (fee ${fmtEth(b.feeEth)})` : ""}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function DepositHistory({ account }: { account: AccountView | null }) {
  const deposits = account?.deposits ?? [];
  if (deposits.length === 0) return null;
  return (
    <div className="mt-3 pt-3 border-t space-y-1" style={{ borderColor: `${PB.gold}22` }}>
      <div className="text-[11px] uppercase tracking-wider font-bold" style={{ color: PB.gold }}>
        Your deposits
      </div>
      {deposits.map((d) => (
        <div key={d.id} className="flex items-center justify-between gap-3 text-xs">
          <span className="text-white">
            {Number(d.tokenAmount).toPrecision(6)} {d.tokenSymbol ?? "token"}
          </span>
          <span style={{ color: d.status === "pending_conversion" ? "#FBBF24" : PB.ink }}>
            {d.status === "pending_conversion"
              ? "Converting to ETH…"
              : `Credited ${fmtEth(d.ethCredited)}`}
          </span>
        </div>
      ))}
    </div>
  );
}

function WithdrawForm({
  chain,
  balance,
  account,
  wallet,
  onChanged,
}: {
  chain: ChainUiConfig;
  balance: number;
  account: AccountView | null;
  wallet: string | undefined;
  onChanged: () => void;
}) {
  const { signMessageAsync } = useSignMessage();
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const payoutAddress = to.trim() || wallet || "";
  const pending = (account?.withdrawals ?? []).filter((w) => w.status === "pending");

  async function request() {
    if (!wallet) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const timestamp = Date.now();
      const action = { kind: "withdraw" as const, amountEth: amount, payoutAddress };
      const signature = await signMessageAsync({ message: buildProbetsPayload(wallet, action, timestamp) });
      const res = await fetch("/api/probets/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: chain.chainId, wallet, signature, timestamp, amountEth: amount, payoutAddress }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Withdrawal failed");
      setStatus("Requested. It's queued for payout — your balance already reflects it.");
      setAmount("");
      onChanged();
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Withdrawal failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex gap-2 items-center">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="Amount"
          inputMode="decimal"
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
        <span className="font-bold text-white">ETH</span>
        <button
          type="button"
          onClick={() => setAmount(balance.toFixed(9).replace(/\.?0+$/, ""))}
          className="px-3 py-2 rounded-full font-bold border"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          Max
        </button>
      </div>

      <input
        value={to}
        onChange={(e) => setTo(e.target.value)}
        placeholder={wallet ? `Pay to ${wallet} (leave blank)` : "Payout address"}
        className="w-full bg-transparent border rounded-lg px-3 py-2 text-white font-mono"
        style={{ borderColor: `${PB.gold}44` }}
      />

      <div className="text-xs" style={{ color: PB.ink }}>
        Minimum $10 worth of ETH, unless you withdraw your whole balance.
      </div>

      <button
        type="button"
        disabled={busy || !(Number(amount) > 0) || Number(amount) > balance}
        onClick={request}
        className="w-full py-2.5 rounded-full font-black uppercase tracking-wide disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "Requesting…" : "Request payout"}
      </button>

      {status && <p style={{ color: PB.gold }}>{status}</p>}
      {error && <p className="text-red-400">{error}</p>}

      {pending.length > 0 && (
        <div className="pt-2 border-t space-y-1" style={{ borderColor: `${PB.gold}22` }}>
          <div style={{ color: PB.ink }}>Pending payouts</div>
          {pending.map((w) => (
            <div key={w.id} className="flex justify-between text-white">
              <span>{fmtEth(w.amountEth)}</span>
              <span style={{ color: PB.ink }}>{new Date(w.requestedAt).toLocaleDateString()}</span>
            </div>
          ))}
        </div>
      )}

      <p className="pt-2 border-t leading-relaxed" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
        Payouts are made in ETH, exactly the amount you request — the network fee is paid by PROBETS, never taken
        from it. Payouts aren&rsquo;t instant: an operator sends each one from the PROBETS wallet. Your balance is
        debited when you request, not when it lands; if a request is rejected the ETH goes straight back.
      </p>
    </div>
  );
}
