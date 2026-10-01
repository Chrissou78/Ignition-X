"use client";

// Custody, in ETH: held versus owed, the deposits waiting to become ETH, and
// the fee sweep.
//
// Both sides of the headline are ETH, so the gap it shows is real and a move
// in the ETH price never changes it. Conversions and sweeps are RECORDED here,
// not performed: the operator makes the transfer from the PROBETS wallet,
// because nothing in this app holds a key that can spend it.
import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSignMessage } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { PB, panelStyle, fmtEth, fmtUsd } from "@/lib/probets/theme";
import { CopyIconButton } from "@/components/CopyableAddress";
import { buildAdminActionPayload, buildAdminSignPayload, AdminAction } from "@/lib/adminAuth";

type Auth = { wallet: string; signature: string; timestamp: number };

interface Custody {
  custodialAddress: string | null;
  feeWallet: string;
  heldEth: number | null;
  otherHoldings: { address: string; symbol: string; amount: number; valueEth: number | null }[];
  owedToUsersEth: number;
  platformFeesEth: number;
  openStakesEth: number;
  pendingWithdrawalsEth: number;
  requiredEth: number;
  surplusEth: number | null;
  pendingConversions: {
    id: number;
    wallet: string;
    tokenAddress: string;
    tokenSymbol: string | null;
    tokenAmount: number;
    createdAt: string;
  }[];
  recentConversions: {
    id: number;
    tokenSymbol: string | null;
    tokenAmount: number;
    ethCredited: number;
    conversionTxHash: string;
    creditedAt: string;
  }[];
  actions: any[];
  ethUsd: number | null;
  dataUpdatedAt: string;
  problems: string[];
}

async function post(path: string, body: unknown) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data;
}

const isHash = (s: string) => /^0x[0-9a-fA-F]{64}$/.test(s.trim());
const field = "bg-transparent border rounded-lg px-2 py-1.5 text-xs text-white min-w-0";
const fieldStyle = { borderColor: `${PB.gold}44` };

export function CustodyPanel({ chain, auth }: { chain: ChainUiConfig; auth: Auth }) {
  const [session, setSession] = useState(auth);
  useEffect(() => {
    setSession(auth);
  }, [auth]);

  const { signMessageAsync } = useSignMessage();

  const custody = useQuery<Custody>({
    queryKey: ["probetsCustody", chain.chainId, session.timestamp],
    queryFn: async () => {
      const res = await fetch(`/api/probets/admin/custody?chainId=${chain.chainId}`, {
        headers: {
          "x-admin-wallet": session.wallet,
          "x-admin-signature": session.signature,
          "x-admin-timestamp": String(session.timestamp),
        },
      });
      if (!res.ok) throw new Error("Unauthorized");
      return res.json();
    },
    refetchInterval: 60_000,
  });

  const d = custody.data;
  const short = d && d.surplusEth !== null && d.surplusEth < 0;
  const usd = (eth: number | null) => (eth === null || !d?.ethUsd ? "" : ` ≈ ${fmtUsd(eth * d.ethUsd)}`);

  const handleSignAgain = async () => {
    const timestamp = Date.now();
    try {
      const sig = await signMessageAsync({ message: buildAdminSignPayload(timestamp) });
      setSession({ wallet: session.wallet, signature: sig, timestamp });
    } catch {
      // User cancelled or signing failed
    }
  };

  return (
    <section className="rounded-panel border p-4 space-y-3" style={panelStyle}>
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-black uppercase tracking-wide text-white">Custody</h2>
          {d?.dataUpdatedAt && (
            <p className="text-[10px]" style={{ color: PB.ink }}>
              as of {new Date(d.dataUpdatedAt).toLocaleTimeString()}
            </p>
          )}
        </div>
        {d?.custodialAddress && (
          <a
            href={`${chain.explorerUrl}/address/${d.custodialAddress}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] font-mono"
            style={{ color: PB.ink }}
          >
            {d.custodialAddress} ↗
          </a>
        )}
      </div>

      {custody.isLoading ? (
        <p className="text-xs" style={{ color: PB.ink }}>Reading the wallet…</p>
      ) : !d ? (
        <>
          <p className="text-xs text-red-400">Couldn&rsquo;t load custody.</p>
          <button
            onClick={handleSignAgain}
            className="px-2 py-1 rounded-full text-[11px] font-bold border"
            style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
          >
            Sign again
          </button>
        </>
      ) : (
        <>
          {custody.isError && (
            <>
              <p className="text-xs text-red-400">Couldn&rsquo;t refresh custody — the figures below may be stale.</p>
              <button
                onClick={handleSignAgain}
                className="px-2 py-1 rounded-full text-[11px] font-bold border"
                style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
              >
                Sign again
              </button>
            </>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-center">
            <Stat label="ETH held" value={fmtEth(d.heldEth)} sub={usd(d.heldEth)} />
            <Stat label="Owed" value={fmtEth(d.requiredEth)} sub={usd(d.requiredEth)} />
            <Stat
              label={short ? (custody.isError ? "SHORTFALL (stale)" : "SHORTFALL") : custody.isError ? "Surplus (stale)" : "Surplus"}
              value={fmtEth(d.surplusEth)}
              sub={usd(d.surplusEth)}
              tone={short ? "bad" : custody.isError ? "neutral" : "good"}
            />
            <Stat label="Staked + queued" value={fmtEth(d.openStakesEth + d.pendingWithdrawalsEth)} />
          </div>

          <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
            Players {fmtEth(d.owedToUsersEth)} · in open markets {fmtEth(d.openStakesEth)} · queued withdrawals{" "}
            {fmtEth(d.pendingWithdrawalsEth)} · platform fees {fmtEth(d.platformFeesEth)}
          </p>

          {short && (
            <p className="text-xs text-red-400 leading-relaxed">
              Custody holds less ETH than it owes. Every balance is a promise this platform has to keep from that
              wallet — until this is positive again, PROBETS cannot pay everyone out. This includes staked ETH in
              open markets and queued withdrawals.
            </p>
          )}

          {d.problems.map((p, i) => (
            <p key={i} className="text-[11px] text-amber-400">{p}</p>
          ))}

          <PendingConversions custody={d} chain={chain} auth={session} signMessage={signMessageAsync} onDone={() => custody.refetch()} />
          <FeeSweep custody={d} chain={chain} auth={session} signMessage={signMessageAsync} onDone={() => custody.refetch()} />
          <History custody={d} />
        </>
      )}
    </section>
  );
}

function PendingConversions({
  custody,
  chain,
  auth,
  signMessage,
  onDone,
}: {
  custody: Custody;
  chain: ChainUiConfig;
  auth: Auth;
  signMessage: (msg: { message: string }) => Promise<string>;
  onDone: () => void;
}) {
  const [openFor, setOpenFor] = useState<number | null>(null);
  const list = custody.pendingConversions;

  return (
    <div className="pt-3 border-t space-y-2" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Deposits waiting to become ETH
      </h3>

      {list.length === 0 ? (
        <p className="text-xs" style={{ color: PB.ink }}>Nothing waiting.</p>
      ) : (
        list.map((p) => {
          const est = custody.otherHoldings.find((h) => h.address === String(p.tokenAddress).toLowerCase());
          const estEth = est && est.valueEth !== null && est.amount > 0 ? (est.valueEth * p.tokenAmount) / est.amount : null;
          return (
            <div key={p.id} className="text-xs">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-white font-bold">
                    {Number(p.tokenAmount).toPrecision(6)} {p.tokenSymbol ?? "token"}
                  </span>{" "}
                  <span style={{ color: PB.ink }}>
                    from <span className="font-mono">{p.wallet.slice(0, 6)}…{p.wallet.slice(-4)}</span> ·{" "}
                    {new Date(p.createdAt).toLocaleString()}
                    {estEth !== null ? ` · about ${fmtEth(estEth)} at today's price` : ""}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <CopyIconButton value={p.tokenAddress} title="Copy token address" />
                  <button
                    type="button"
                    onClick={() => setOpenFor(openFor === p.id ? null : p.id)}
                    className="px-2 py-1 rounded-full text-[11px] font-bold border"
                    style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
                  >
                    Record conversion
                  </button>
                </div>
              </div>
              {openFor === p.id && (
                <ConvertForm
                  depositId={p.id}
                  chain={chain}
                  auth={auth}
                  signMessage={signMessage}
                  onDone={() => {
                    setOpenFor(null);
                    onDone();
                  }}
                />
              )}
            </div>
          );
        })
      )}

      {list.length > 0 && (
        <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
          Sell each deposit to {chain.nativeCurrencyLabel} from the PROBETS wallet, then record the ETH the sale
          returned. The depositor is credited exactly that — not the estimate above.
        </p>
      )}
    </div>
  );
}

function ConvertForm({
  depositId,
  chain,
  auth,
  signMessage,
  onDone,
}: {
  depositId: number;
  chain: ChainUiConfig;
  auth: Auth;
  signMessage: (msg: { message: string }) => Promise<string>;
  onDone: () => void;
}) {
  const [ethAmount, setEthAmount] = useState("");
  const [txHash, setTxHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const action: AdminAction = { kind: "convert", depositId, ethAmount, txHash: txHash.trim() };
      const signature = await signMessage({ message: buildAdminActionPayload(action, timestamp) });
      await post("/api/probets/admin/custody", {
        wallet: auth.wallet,
        signature,
        timestamp,
        chainId: chain.chainId,
        kind: "convert",
        depositId,
        ethAmount,
        txHash: txHash.trim(),
      });
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 mb-3 flex flex-wrap gap-2 items-center">
      <input
        value={ethAmount}
        onChange={(e) => setEthAmount(e.target.value.replace(/[^0-9.]/g, ""))}
        placeholder={`${chain.nativeCurrencyLabel} received`}
        className={`${field} w-36`}
        style={fieldStyle}
      />
      <input
        value={txHash}
        onChange={(e) => setTxHash(e.target.value)}
        placeholder="Swap tx hash"
        className={`${field} flex-1 min-w-[14rem] font-mono`}
        style={fieldStyle}
      />
      <button
        type="button"
        disabled={busy || !(Number(ethAmount) > 0) || !isHash(txHash)}
        onClick={save}
        className="px-3 py-1.5 rounded-full text-[11px] font-black uppercase disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "…" : "Credit"}
      </button>
      {error && <p className="w-full text-[11px] text-red-400">{error}</p>}
    </div>
  );
}

function FeeSweep({
  custody,
  chain,
  auth,
  signMessage,
  onDone,
}: {
  custody: Custody;
  chain: ChainUiConfig;
  auth: Auth;
  signMessage: (msg: { message: string }) => Promise<string>;
  onDone: () => void;
}) {
  const [ethAmount, setEthAmount] = useState("");
  const [txHash, setTxHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const action: AdminAction = { kind: "fee_sweep", ethAmount, txHash: txHash.trim() };
      const signature = await signMessage({ message: buildAdminActionPayload(action, timestamp) });
      await post("/api/probets/admin/custody", {
        wallet: auth.wallet,
        signature,
        timestamp,
        chainId: chain.chainId,
        kind: "fee_sweep",
        ethAmount,
        txHash: txHash.trim(),
      });
      setEthAmount("");
      setTxHash("");
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pt-3 border-t space-y-2" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Sweep fees to the platform wallet
      </h3>
      <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
        {fmtEth(custody.platformFeesEth)} has accrued. Send it from the PROBETS wallet to{" "}
        <span className="font-mono text-white">{custody.feeWallet}</span>, then record it here — that debits the
        accrued balance, so the ledger stops claiming custody holds ETH that has left it. Sweeping more than has
        accrued is refused.
      </p>

      <div className="flex flex-wrap gap-2 items-center">
        <input
          value={ethAmount}
          onChange={(e) => setEthAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="ETH sent"
          className={`${field} w-28`}
          style={fieldStyle}
        />
        <button
          type="button"
          onClick={() => setEthAmount(String(custody.platformFeesEth))}
          className="px-2.5 py-1.5 rounded-full text-[11px] font-bold border"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          All
        </button>
        <input
          value={txHash}
          onChange={(e) => setTxHash(e.target.value)}
          placeholder="Transfer tx hash"
          className={`${field} flex-1 min-w-[14rem] font-mono`}
          style={fieldStyle}
        />
        <button
          type="button"
          disabled={busy || !(Number(ethAmount) > 0) || !isHash(txHash)}
          onClick={save}
          className="px-3 py-1.5 rounded-full text-[11px] font-black uppercase disabled:opacity-40"
          style={{ background: PB.orange, color: PB.navyDeep }}
        >
          {busy ? "…" : "Record sweep"}
        </button>
      </div>
      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </div>
  );
}

function History({ custody }: { custody: Custody }) {
  const sweeps = (custody.actions ?? []).filter((a) => a.kind === "fee_sweep");
  if (!sweeps.length && !custody.recentConversions.length) return null;
  return (
    <div className="pt-3 border-t space-y-1" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Recent treasury activity
      </h3>
      {custody.recentConversions.map((c) => (
        <div key={`c${c.id}`} className="flex items-center justify-between gap-3 text-[11px]">
          <span className="text-white">
            Converted {Number(c.tokenAmount).toPrecision(4)} {c.tokenSymbol ?? "token"} → {fmtEth(c.ethCredited)}
          </span>
          <span style={{ color: PB.ink }}>{new Date(c.creditedAt).toLocaleString()}</span>
        </div>
      ))}
      {sweeps.map((a) => (
        <div key={`s${a.id}`} className="flex items-center justify-between gap-3 text-[11px]">
          <span className="text-white">Swept {fmtEth(Number(a.eth_amount))} to the fee wallet</span>
          <span style={{ color: PB.ink }}>{new Date(a.created_at).toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" | "neutral" }) {
  return (
    <div className="border rounded-xl px-2 py-2" style={{ borderColor: tone === "bad" ? "#F8717155" : `${PB.gold}22` }}>
      <div className="text-[10px] uppercase tracking-wider" style={{ color: tone === "bad" ? "#F87171" : PB.ink }}>
        {label}
      </div>
      <div
        className="font-display font-black text-lg"
        style={{ color: tone === "bad" ? "#F87171" : tone === "good" ? "#46E08A" : "#fff" }}
      >
        {value}
      </div>
      {sub && <div className="text-[10px]" style={{ color: PB.ink }}>{sub}</div>}
    </div>
  );
}
