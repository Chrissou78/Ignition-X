"use client";
// Admin-only strip at the top of the home page: how much of each Alchemy account's monthly compute-unit cap is spent.
// Collapsed by default so a stray page view never asks the wallet to sign; "Show" signs once (or reuses the session
// token kept in sessionStorage) and then polls /api/admin/rpc-usage. The server re-checks the token on every call.
import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { useIsAdminWallet } from "@/hooks/useIsAdminWallet";
import { buildAdminSignPayload } from "@/lib/adminAuth";

const STORAGE_KEY = "ignitionx.adminSession";
const POLL_MS = 60_000;

type Row = {
  label: string;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  percentUsed: number | null;
  limitUnit: string | null;
  monthToDate: number | null;
  periodEnd: string | null;
  dataThrough: string | null;
  error: string | null;
};

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** The stored token, only if it is for this wallet and not expired. The payload is readable (it is signed, not secret),
 *  so this is a convenience: the server decides. */
function validFor(token: string, wallet: string): string | null {
  try {
    const payload = JSON.parse(atob(token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"))) as { wallet?: string; exp?: number };
    if (payload.wallet?.toLowerCase() !== wallet.toLowerCase() || typeof payload.exp !== "number" || payload.exp <= Date.now()) return null;
    return token;
  } catch {
    return null;
  }
}
function readToken(wallet: string): string | null {
  try {
    const token = sessionStorage.getItem(STORAGE_KEY);
    return token ? validFor(token, wallet) : null;
  } catch {
    return null;
  }
}
function storeToken(token: string | null) {
  try {
    if (token) sessionStorage.setItem(STORAGE_KEY, token);
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: the strip just asks for a signature again next time */
  }
}

function barColor(pct: number): string {
  if (pct >= 95) return "bg-down";
  if (pct >= 80) return "bg-amber-400";
  return "bg-ignite";
}

function UsageRow({ row }: { row: Row }) {
  const unit = row.limitUnit === "USD" ? "USD" : "CU";
  const fmt = (n: number) => (unit === "USD" ? `$${compact.format(n)}` : compact.format(n));
  const pct = row.percentUsed;
  const hasCap = row.limit !== null && row.used !== null && pct !== null;
  const reset = row.periodEnd ? new Date(row.periodEnd) : null;
  return (
    <li className="py-2 min-w-0">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <span className="font-bold text-ink truncate max-w-full">{row.label}</span>
        {hasCap ? (
          <span className="text-cream tabular-nums">{fmt(row.used!)} / {fmt(row.limit!)}{unit === "CU" ? " CU" : ""} ({Math.round(pct!)}%)</span>
        ) : (
          !row.error && <span className="text-muted">no cap set</span>
        )}
      </div>
      {hasCap && (
        <div
          role="progressbar"
          aria-label={`${row.label} Alchemy usage`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, Math.round(pct!))}
          className="mt-1.5 h-2 w-full rounded-full bg-raise overflow-hidden"
        >
          <div className={`h-full rounded-full ${barColor(pct!)}`} style={{ width: `${Math.max(2, Math.min(100, pct!))}%` }} />
        </div>
      )}
      <div className="mt-1 flex gap-x-4 gap-y-0.5 flex-wrap text-muted">
        {row.monthToDate !== null && <span className="tabular-nums">month to date {fmt(row.monthToDate)}{unit === "CU" ? " CU" : ""}</span>}
        {reset && !Number.isNaN(reset.getTime()) && <span>resets {reset.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>}
        {row.error && <span role="alert" className="text-down">{row.error}</span>}
      </div>
    </li>
  );
}

export function AdminRpcUsageBar() {
  const { address } = useAccount();
  const isAdmin = useIsAdminWallet(address);
  const { signMessageAsync } = useSignMessage();

  const [active, setActive] = useState(false); // expanded, with a token
  const [busy, setBusy] = useState(false); // waiting on the signature or the first load
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);
  // Kept beside sessionStorage so a browser that refuses storage still gets past the first load.
  const tokenRef = useRef<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);

  // A different wallet (or a disconnect) must not keep the previous admin's numbers on screen.
  useEffect(() => {
    setActive(false);
    setRows(null);
    setNote(null);
    tokenRef.current = null;
  }, [address]);

  const load = useCallback(async (token: string): Promise<"ok" | "expired" | "error"> => {
    try {
      const res = await fetch("/api/admin/rpc-usage", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      if (res.status === 401) return "expired";
      if (!res.ok) return "error";
      const json = (await res.json()) as { accounts: Row[]; fetchedAt: string };
      setRows(json.accounts);
      setFetchedAt(new Date(json.fetchedAt));
      return "ok";
    } catch {
      return "error";
    }
  }, []);

  const expire = useCallback(() => {
    storeToken(null);
    tokenRef.current = null;
    setActive(false);
    setNote({ text: "Session expired — Show again", bad: false });
  }, []);

  // Poll only while expanded. The first load runs here too, so Show only has to get the token.
  useEffect(() => {
    if (!active || !address) return;
    let stopped = false;
    const tick = async () => {
      const token = readToken(address) ?? (tokenRef.current ? validFor(tokenRef.current, address) : null);
      if (!token) return expire();
      const r = await load(token);
      setBusy(false);
      if (stopped) return;
      if (r === "expired") expire();
      else if (r === "error") setNote({ text: "Couldn't load usage. Retrying.", bad: true });
      else setNote(null);
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [active, address, load, expire]);

  const show = async () => {
    if (!address || busy) return;
    setNote(null);
    setBusy(true);
    if (!readToken(address) && !(tokenRef.current && validFor(tokenRef.current, address))) {
      try {
        const timestamp = Date.now();
        const signature = await signMessageAsync({ message: buildAdminSignPayload(timestamp) });
        const res = await fetch("/api/admin/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ wallet: address, signature, timestamp }),
        });
        if (!res.ok) throw new Error(String(res.status));
        const { token } = (await res.json()) as { token: string };
        tokenRef.current = token;
        storeToken(token);
      } catch {
        setBusy(false);
        setNote({ text: "Sign-in didn't complete", bad: true });
        return;
      }
    }
    setActive(true);
  };

  if (!isAdmin) return null;

  return (
    <section aria-label="RPC usage" className="relative z-[40] bg-panel border-b border-line text-[13px]">
      <div className="max-w-6xl mx-auto px-4 py-2">
        {!active ? (
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="font-bold uppercase tracking-wide text-xs text-muted">RPC usage</span>
              {note && <span className={`ml-3 ${note.bad ? "text-down" : "text-muted"}`}>{note.text}</span>}
            </span>
            <button
              type="button"
              onClick={show}
              disabled={busy}
              className="shrink-0 text-xs font-bold uppercase tracking-wide px-3 py-1 rounded-full border border-line text-muted hover:text-cream hover:border-silver disabled:opacity-50"
            >
              {busy ? "Signing…" : "Show"}
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <span className="font-bold uppercase tracking-wide text-xs text-muted">RPC usage</span>
            </div>
            {rows === null ? (
              <p className="py-2 text-muted">Loading…</p>
            ) : rows.length === 0 ? (
              <p className="py-2 text-muted">No Alchemy accounts configured (ALCHEMY_USAGE_ACCOUNTS).</p>
            ) : (
              <ul className="divide-y divide-line">
                {rows.map((r) => <UsageRow key={r.label} row={r} />)}
              </ul>
            )}
            {note && <p role="alert" className={`pt-1 ${note.bad ? "text-down" : "text-muted"}`}>{note.text}</p>}
            <div className="flex items-center justify-between gap-3 pt-1 text-xs text-muted">
              <span>{fetchedAt ? `updated ${fetchedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}</span>
              <button
                type="button"
                onClick={() => setActive(false)}
                className="font-bold uppercase tracking-wide px-3 py-1 rounded-full border border-line hover:text-cream hover:border-silver"
              >
                Hide
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
