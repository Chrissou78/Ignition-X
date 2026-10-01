"use client";

// Reconciliation, liquify and fee sweep — the operator's side of custody.
//
// The headline is deliberately blunt: held versus owed, and the difference.
// Nothing on-chain enforces PROBETS balances, so this comparison is the only
// thing that would ever reveal a shortfall, and it should be uncomfortable to
// look at when it is negative.
//
// Both actions below are RECORDED here, not performed. The transfers are made
// by the operator from the custodial wallet, because nothing in this app holds
// a key that can spend it.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { PB, panelStyle, fmtUsd } from "@/lib/probets/theme";
import { CopyIconButton } from "@/components/CopyableAddress";

type Auth = { wallet: string; signature: string; timestamp: number };

interface Holding {
  address: string | null;
  symbol: string;
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
  isPayoutAsset: boolean;
}

interface Custody {
  custodialAddress: string | null;
  feeWallet: string;
  holdings: Holding[];
  heldUsd: number | null;
  owedToUsers: number;
  platformFees: number;
  custodyRequiredUsd: number;
  surplusUsd: number | null;
  actions: any[];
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

export function CustodyPanel({ chain, auth }: { chain: ChainUiConfig; auth: Auth }) {
  const custody = useQuery<Custody>({
    queryKey: ["probetsCustody", chain.chainId, auth.timestamp],
    queryFn: async () => {
      const q = new URLSearchParams({
        wallet: auth.wallet,
        signature: auth.signature,
        timestamp: String(auth.timestamp),
        chainId: String(chain.chainId),
      });
      const res = await fetch(`/api/probets/admin/custody?${q}`);
      if (!res.ok) throw new Error("Unauthorized");
      return res.json();
    },
    refetchInterval: 60_000,
  });

  const d = custody.data;
  const short = d && d.surplusUsd !== null && d.surplusUsd < 0;

  return (
    <section className="rounded-panel border p-4 space-y-3" style={panelStyle}>
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <h2 className="text-sm font-black uppercase tracking-wide text-white">Custody</h2>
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
        <p className="text-xs text-red-400">Couldn&rsquo;t load custody.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-center">
            <Stat label="Wallet holds" value={d.heldUsd === null ? "—" : fmtUsd(d.heldUsd)} />
            <Stat label="Owed to users" value={fmtUsd(d.owedToUsers)} />
            <Stat label="Platform fees" value={fmtUsd(d.platformFees)} />
            <Stat
              label={short ? "SHORTFALL" : "Surplus"}
              value={d.surplusUsd === null ? "—" : fmtUsd(d.surplusUsd)}
              tone={short ? "bad" : "good"}
            />
          </div>

          {short && (
            <p className="text-xs text-red-400 leading-relaxed">
              The wallet is holding less than it owes. Every user balance is a promise this platform has to keep
              from that wallet — until this is positive again, PROBETS cannot pay everyone out.
            </p>
          )}

          {d.problems.map((p, i) => (
            <p key={i} className="text-[11px] text-amber-400">{p}</p>
          ))}

          <Holdings custody={d} chain={chain} auth={auth} onDone={() => custody.refetch()} />
          <FeeSweep custody={d} auth={auth} onDone={() => custody.refetch()} />
          <History actions={d.actions} />
        </>
      )}
    </section>
  );
}

function Holdings({
  custody,
  chain,
  auth,
  onDone,
}: {
  custody: Custody;
  chain: ChainUiConfig;
  auth: Auth;
  onDone: () => void;
}) {
  const [openFor, setOpenFor] = useState<string | null>(null);
  const toLiquify = custody.holdings.filter((h) => !h.isPayoutAsset && h.amount > 0);

  return (
    <div className="pt-3 border-t space-y-2" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Holdings
      </h3>

      {custody.holdings.length === 0 ? (
        <p className="text-xs" style={{ color: PB.ink }}>The wallet is empty.</p>
      ) : (
        custody.holdings.map((h) => (
          <div key={h.address ?? "native"} className="text-xs">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-white font-bold">{h.symbol}</span>
                <span style={{ color: PB.ink }}>{h.amount.toPrecision(6)}</span>
                {!h.isPayoutAsset && (
                  <span
                    className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded"
                    style={{ background: `${PB.orange}33`, color: PB.orange }}
                  >
                    liquify
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span style={{ color: PB.ink }}>{h.valueUsd === null ? "no price" : fmtUsd(h.valueUsd)}</span>
                {h.address && <CopyIconButton value={h.address} title="Copy token address" />}
                {!h.isPayoutAsset && (
                  <button
                    type="button"
                    onClick={() => setOpenFor(openFor === h.address ? null : h.address)}
                    className="px-2 py-1 rounded-full text-[11px] font-bold border"
                    style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
                  >
                    Record sale
                  </button>
                )}
              </div>
            </div>
            {openFor === h.address && h.address && (
              <LiquifyForm
                holding={h}
                chain={chain}
                auth={auth}
                onDone={() => {
                  setOpenFor(null);
                  onDone();
                }}
              />
            )}
          </div>
        ))
      )}

      {toLiquify.length > 0 && (
        <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
          Sell these down to {chain.nativeCurrencyLabel} from the custodial wallet, then record each sale here.
          Selling changes what the wallet holds, not what it owes, so recording one is bookkeeping — no balance
          moves.
        </p>
      )}
    </div>
  );
}

function LiquifyForm({
  holding,
  chain,
  auth,
  onDone,
}: {
  holding: Holding;
  chain: ChainUiConfig;
  auth: Auth;
  onDone: () => void;
}) {
  const [tokenAmount, setTokenAmount] = useState(String(holding.amount));
  const [ethAmount, setEthAmount] = useState("");
  const [txHash, setTxHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/probets/admin/custody", {
        ...auth,
        kind: "liquify",
        tokenAddress: holding.address,
        tokenSymbol: holding.symbol,
        tokenAmount,
        ethAmount,
        usdValue: holding.priceUsd ? Number(tokenAmount) * holding.priceUsd : undefined,
        txHash: txHash.trim(),
      });
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const field = "bg-transparent border rounded-lg px-2 py-1.5 text-xs text-white min-w-0";
  const fieldStyle = { borderColor: `${PB.gold}44` };

  return (
    <div className="mt-2 mb-3 flex flex-wrap gap-2 items-center">
      <input
        value={tokenAmount}
        onChange={(e) => setTokenAmount(e.target.value.replace(/[^0-9.]/g, ""))}
        placeholder={`${holding.symbol} sold`}
        className={`${field} w-28`}
        style={fieldStyle}
      />
      <input
        value={ethAmount}
        onChange={(e) => setEthAmount(e.target.value.replace(/[^0-9.]/g, ""))}
        placeholder={`${chain.nativeCurrencyLabel} received`}
        className={`${field} w-32`}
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
        disabled={busy || !/^0x[0-9a-fA-F]{64}$/.test(txHash.trim())}
        onClick={save}
        className="px-3 py-1.5 rounded-full text-[11px] font-black uppercase disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "…" : "Record"}
      </button>
      {error && <p className="w-full text-[11px] text-red-400">{error}</p>}
    </div>
  );
}

function FeeSweep({ custody, auth, onDone }: { custody: Custody; auth: Auth; onDone: () => void }) {
  const [usdValue, setUsdValue] = useState("");
  const [ethAmount, setEthAmount] = useState("");
  const [txHash, setTxHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/probets/admin/custody", {
        ...auth,
        kind: "fee_sweep",
        usdValue,
        ethAmount,
        destination: custody.feeWallet,
        txHash: txHash.trim(),
      });
      setUsdValue("");
      setEthAmount("");
      setTxHash("");
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const field = "bg-transparent border rounded-lg px-2 py-1.5 text-xs text-white min-w-0";
  const fieldStyle = { borderColor: `${PB.gold}44` };

  return (
    <div className="pt-3 border-t space-y-2" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Sweep fees to the platform wallet
      </h3>
      <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
        {fmtUsd(custody.platformFees)} has accrued. Send it from the custodial wallet to{" "}
        <span className="font-mono text-white">{custody.feeWallet}</span>, then record it here — that debits the
        accrued balance, so the ledger stops claiming custody holds money that has left it. Sweeping more than has
        accrued is refused.
      </p>

      <div className="flex flex-wrap gap-2 items-center">
        <input
          value={usdValue}
          onChange={(e) => setUsdValue(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="USD swept"
          className={`${field} w-28`}
          style={fieldStyle}
        />
        <button
          type="button"
          onClick={() => setUsdValue(String(Math.floor(custody.platformFees * 100) / 100))}
          className="px-2.5 py-1.5 rounded-full text-[11px] font-bold border"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          All
        </button>
        <input
          value={ethAmount}
          onChange={(e) => setEthAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="ETH sent"
          className={`${field} w-28`}
          style={fieldStyle}
        />
        <input
          value={txHash}
          onChange={(e) => setTxHash(e.target.value)}
          placeholder="Transfer tx hash"
          className={`${field} flex-1 min-w-[14rem] font-mono`}
          style={fieldStyle}
        />
        <button
          type="button"
          disabled={busy || !(Number(usdValue) > 0) || !/^0x[0-9a-fA-F]{64}$/.test(txHash.trim())}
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

function History({ actions }: { actions: any[] }) {
  if (!actions?.length) return null;
  return (
    <div className="pt-3 border-t space-y-1" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Recent treasury activity
      </h3>
      {actions.map((a) => (
        <div key={a.id} className="flex items-center justify-between gap-3 text-[11px]">
          <span className="text-white">
            {a.kind === "liquify"
              ? `Sold ${Number(a.token_amount ?? 0).toPrecision(4)} ${a.token_symbol ?? "token"}`
              : `Swept ${fmtUsd(Number(a.usd_value))} to the fee wallet`}
          </span>
          <span style={{ color: PB.ink }}>{new Date(a.created_at).toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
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
    </div>
  );
}
