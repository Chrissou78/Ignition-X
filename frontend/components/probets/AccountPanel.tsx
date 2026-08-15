"use client";

// Money in, money out, and what you have riding.
//
// The honest part of this panel is the warning at the bottom. PROBETS holds
// user funds in an ordinary wallet — there is no contract enforcing the
// balance, only a ledger the platform keeps — and anyone putting money in
// deserves to read that in plain words before they do, not in a terms page.
import { useState } from "react";
import { useAccount, useSendTransaction, useSignMessage } from "wagmi";
import { parseEther } from "viem";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { buildProbetsPayload } from "@/lib/probets/auth";
import { AccountView } from "@/lib/probets/types";
import { PB, panelStyle, fmtUsd } from "@/lib/probets/theme";
import { CopyIconButton } from "@/components/CopyableAddress";

interface ProbetsConfig {
  depositsEnabled: boolean;
  custodialAddress: string | null;
  platformFeePct: number;
  minLiquidityUsd: number;
  maxPoolSharePct: number;
}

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
  const [tab, setTab] = useState<"bets" | "deposit" | "withdraw">("bets");

  const { data: config } = useQuery<ProbetsConfig>({
    queryKey: ["probetsConfig"],
    queryFn: async () => (await fetch("/api/probets/config")).json(),
    staleTime: 5 * 60_000,
  });

  const balance = account?.balanceUsd ?? 0;
  const openStake = (account?.bets ?? [])
    .filter((b) => b.status === "open")
    .reduce((s, b) => s + b.stakeUsd, 0);

  return (
    <div className="rounded-panel border px-4 py-3" style={panelStyle}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-wider font-bold" style={{ color: PB.gold }}>
            Your balance
          </div>
          <div className="font-display font-black text-2xl text-white">{fmtUsd(balance)}</div>
          {openStake > 0 && (
            <div className="text-[11px]" style={{ color: PB.ink }}>
              {fmtUsd(openStake)} riding on open markets
            </div>
          )}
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
        {tab === "deposit" && <DepositForm chain={chain} config={config} onChanged={onChanged} />}
        {tab === "withdraw" && (
          <WithdrawForm balance={balance} account={account} wallet={address} onChanged={onChanged} />
        )}
      </div>
    </div>
  );
}

function BetHistory({ account }: { account: AccountView | null }) {
  const bets = account?.bets ?? [];
  if (bets.length === 0) {
    return <p className="text-xs" style={{ color: PB.ink }}>No bets yet.</p>;
  }
  return (
    <div className="space-y-1.5 max-h-72 overflow-y-auto">
      {bets.map((b) => (
        <div key={b.id} className="flex items-center justify-between gap-3 text-xs">
          <div className="min-w-0">
            <div className="text-white truncate">
              {b.outcomeLabel} <span style={{ color: PB.ink }}>— {b.question}</span>
            </div>
            <div style={{ color: PB.ink }}>
              {fmtUsd(b.stakeUsd)}
              {b.tokenSymbol ? ` (${Number(b.tokenAmount).toPrecision(4)} ${b.tokenSymbol})` : ""}
            </div>
          </div>
          <div className="text-right shrink-0">
            <div
              className="font-bold"
              style={{
                color:
                  b.status === "won" ? "#4ADE80" : b.status === "lost" ? "#F87171" : b.status === "refunded" ? PB.gold : PB.ink,
              }}
            >
              {b.status === "open" ? "Open" : b.status}
            </div>
            {b.payoutUsd !== null && b.status !== "lost" && (
              <div style={{ color: PB.ink }}>
                {fmtUsd(b.payoutUsd)}
                {b.feeUsd ? ` (fee ${fmtUsd(b.feeUsd)})` : ""}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function DepositForm({
  chain,
  config,
  onChanged,
}: {
  chain: ChainUiConfig;
  config: ProbetsConfig | undefined;
  onChanged: () => void;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { sendTransactionAsync } = useSendTransaction();
  const [amount, setAmount] = useState("");
  const [hash, setHash] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!config) return <p className="text-xs" style={{ color: PB.ink }}>Loading…</p>;
  if (!config.depositsEnabled || !config.custodialAddress) {
    return (
      <p className="text-xs text-amber-400">
        Deposits are turned off — no PROBETS wallet is configured yet. Nothing should be sent anywhere until this
        panel shows an address.
      </p>
    );
  }

  /** The route needs several confirmations before it will credit, so a fresh
   *  deposit is retried rather than reported as a failure. */
  async function claim(txHash: string) {
    if (!address) return;
    const timestamp = Date.now();
    const signature = await signMessageAsync({
      message: buildProbetsPayload(address, { kind: "deposit", txHash }, timestamp),
    });

    for (let attempt = 0; attempt < 20; attempt++) {
      const res = await fetch("/api/probets/deposit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: chain.chainId, wallet: address, signature, timestamp, txHash }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        setStatus(
          data.creditedUsd > 0
            ? `Credited ${fmtUsd(data.creditedUsd)}.`
            : "That deposit was already credited."
        );
        onChanged();
        return;
      }
      // 425 is "not enough confirmations yet" — the one error worth waiting on.
      if (res.status !== 425) throw new Error(data?.error ?? "Deposit failed");
      setStatus(data.error);
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error("Still waiting for confirmations. Paste the hash again in a minute.");
  }

  async function sendAndClaim() {
    if (!address || !config?.custodialAddress) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const txHash = await sendTransactionAsync({
        to: config.custodialAddress as `0x${string}`,
        value: parseEther(amount),
      });
      setStatus("Sent. Waiting for confirmations…");
      await claim(txHash);
      setAmount("");
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Deposit failed");
    } finally {
      setBusy(false);
    }
  }

  async function claimPasted() {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await claim(hash.trim());
      setHash("");
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Deposit failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-2" style={{ color: PB.ink }}>
        <span>PROBETS wallet</span>
        <span className="font-mono text-white break-all">{config.custodialAddress}</span>
        <CopyIconButton value={config.custodialAddress} />
      </div>

      <div className="flex gap-2">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder={`0.05 ${chain.nativeCurrencyLabel}`}
          inputMode="decimal"
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
        <button
          type="button"
          disabled={busy || !(Number(amount) > 0)}
          onClick={sendAndClaim}
          className="px-4 py-2 rounded-full font-black uppercase tracking-wide disabled:opacity-40"
          style={{ background: PB.orange, color: PB.navyDeep }}
        >
          {busy ? "…" : "Send"}
        </button>
      </div>

      <div>
        <div className="mb-1" style={{ color: PB.ink }}>
          Sent USDG or a launched token from your wallet instead? Paste the transaction hash and it&rsquo;ll be
          priced and credited.
        </div>
        <div className="flex gap-2">
          <input
            value={hash}
            onChange={(e) => setHash(e.target.value)}
            placeholder="0x…"
            className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-white font-mono"
            style={{ borderColor: `${PB.gold}44` }}
          />
          <button
            type="button"
            disabled={busy || !/^0x[0-9a-fA-F]{64}$/.test(hash.trim())}
            onClick={claimPasted}
            className="px-4 py-2 rounded-full font-bold border disabled:opacity-40"
            style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
          >
            Credit
          </button>
        </div>
      </div>

      {status && <p style={{ color: PB.gold }}>{status}</p>}
      {error && <p className="text-red-400">{error}</p>}

      <p className="pt-2 border-t leading-relaxed" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
        <strong className="text-amber-400">Read this first.</strong> Deposits are held in an ordinary wallet the
        platform controls, not in a smart contract. Your balance is a record PROBETS keeps, and paying it out depends
        on PROBETS being solvent and able to. Only deposit what you would be willing to lose entirely if that wallet
        were compromised. Launched tokens need at least {fmtUsd(config.minLiquidityUsd, 0)} of liquidity and one
        deposit can&rsquo;t exceed {config.maxPoolSharePct}% of their pool.
      </p>
    </div>
  );
}

function WithdrawForm({
  balance,
  account,
  wallet,
  onChanged,
}: {
  balance: number;
  account: AccountView | null;
  wallet: string | undefined;
  onChanged: () => void;
}) {
  const { signMessageAsync } = useSignMessage();
  const [amount, setAmount] = useState("");
  const [asset, setAsset] = useState<"ETH" | "USDG">("ETH");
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
      const action = {
        kind: "withdraw" as const,
        amountUsd: amount,
        payoutAsset: asset,
        payoutAddress,
      };
      const signature = await signMessageAsync({ message: buildProbetsPayload(wallet, action, timestamp) });
      const res = await fetch("/api/probets/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet, signature, timestamp, amountUsd: amount, payoutAsset: asset, payoutAddress }),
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
      <div className="flex gap-2">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="Amount in USD"
          inputMode="decimal"
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
        <select
          value={asset}
          onChange={(e) => setAsset(e.target.value as "ETH" | "USDG")}
          className="bg-transparent border rounded-lg px-2 py-2 text-white"
          style={{ borderColor: `${PB.gold}44` }}
        >
          <option value="ETH" className="bg-[#0B1E3D]">ETH</option>
          <option value="USDG" className="bg-[#0B1E3D]">USDG</option>
        </select>
        <button
          type="button"
          onClick={() => setAmount(String(Math.floor(balance * 100) / 100))}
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
              <span>{fmtUsd(w.amountUsd)} in {w.payoutAsset}</span>
              <span style={{ color: PB.ink }}>{new Date(w.requestedAt).toLocaleDateString()}</span>
            </div>
          ))}
        </div>
      )}

      <p className="pt-2 border-t leading-relaxed" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
        Payouts are sent by hand from the PROBETS wallet, so they are not instant. Your balance is debited when you
        request, not when it lands — if a request is rejected the money goes straight back.
      </p>
    </div>
  );
}
