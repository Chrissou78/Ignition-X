"use client";
// Admin-only floating pill on the home page: how much of each Alchemy account's monthly compute-unit cap is spent.
// It floats (fixed, under the nav) because the nav is a fixed header that would cover anything placed in flow.
// Clicking it signs once (or reuses the session token kept in sessionStorage) and opens a panel that polls
// /api/admin/rpc-usage. A wallet signature is only ever asked for by a click; the server re-checks the token on every call.
import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { useIsAdminWallet } from "@/hooks/useIsAdminWallet";
import { buildAdminSignPayload } from "@/lib/adminAuth";

const STORAGE_KEY = "ignitionx.adminSession";
const PANEL_ID = "admin-rpc-usage-panel";
const OPEN_POLL_MS = 60_000;
const PILL_POLL_MS = 5 * 60_000;

type Row = {
  label: string;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  percentUsed: number | null;
  limitUnit: string | null;
  monthToDate: number | null;
  monthToDateUnit: string | null;
  periodEnd: string | null;
  dataThrough: string | null;
  error: string | null;
};

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** The token, only if it is for this wallet and not expired. The payload is readable (it is signed, not secret), so
 *  this is a convenience: the server decides. */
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
    /* private mode: the pill just asks for a signature again next time */
  }
}

function level(pct: number): "ok" | "warn" | "bad" {
  return pct >= 95 ? "bad" : pct >= 80 ? "warn" : "ok";
}
const BAR = { ok: "bg-ignite", warn: "bg-amber-400", bad: "bg-down" };
const PILL = { ok: "text-cream border-line", warn: "text-amber-400 border-amber-400/50", bad: "text-down border-down/60" };

/** Alchemy names the unit like ALCHEMY_COMPUTE_UNIT; the cap's own unit is CU or USD. */
function unitOf(raw: string | null): "CU" | "USD" | null {
  if (!raw) return null;
  const u = raw.toUpperCase();
  return u === "USD" ? "USD" : u === "CU" || u.includes("COMPUTE") ? "CU" : null;
}
const fmt = (n: number, unit: "CU" | "USD" | null) => (unit === "USD" ? `$${compact.format(n)}` : `${compact.format(n)}${unit === "CU" ? " CU" : ""}`);

function UsageRow({ row }: { row: Row }) {
  const capUnit = unitOf(row.limitUnit) ?? "CU";
  const pct = row.percentUsed;
  // The bar needs only the cap and a percent; `used` just makes the label fuller.
  const hasBar = row.limit !== null && pct !== null;
  const pctText = hasBar ? Math.round(pct!) : 0;
  const unitWord = capUnit === "USD" ? "US dollars" : "compute units";
  const reset = row.periodEnd ? new Date(row.periodEnd) : null;
  const mtdUnit = unitOf(row.monthToDateUnit);
  return (
    <li className="py-2.5 min-w-0">
      <div className="flex items-baseline justify-between gap-x-3 gap-y-0.5 flex-wrap">
        <span className="font-bold text-ink break-words min-w-0">{row.label}</span>
        {hasBar ? (
          <span className="text-cream tabular-nums">
            {row.used !== null ? `${fmt(row.used, capUnit)} / ${fmt(row.limit!, capUnit)} (${pctText}%)` : `${pctText}% of ${fmt(row.limit!, capUnit)}`}
          </span>
        ) : (
          !row.error && <span className="text-silver">no cap set</span>
        )}
      </div>
      {hasBar && (
        <div
          role="progressbar"
          aria-label={`${row.label} Alchemy usage`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, pctText)}
          aria-valuetext={row.used !== null ? `${compact.format(row.used)} of ${compact.format(row.limit!)} ${unitWord}, ${pctText}%` : `${pctText}% of ${compact.format(row.limit!)} ${unitWord}`}
          className="mt-1.5 h-2 w-full rounded-full bg-raise overflow-hidden"
        >
          <div className={`h-full rounded-full ${BAR[level(pct!)]}`} style={{ width: `${Math.max(2, Math.min(100, pct!))}%` }} />
        </div>
      )}
      <div className="mt-1 flex gap-x-4 gap-y-0.5 flex-wrap text-silver">
        {row.monthToDate !== null && <span className="tabular-nums">month to date {fmt(row.monthToDate, mtdUnit)}</span>}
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

  const [open, setOpen] = useState(false);
  const [authed, setAuthed] = useState(false); // a valid token is known; polling runs only then
  const [busy, setBusy] = useState(false); // waiting on the signature
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fetchedAt, setFetchedAt] = useState<Date | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  // Kept beside sessionStorage so a browser that refuses storage still gets past the first load.
  const tokenRef = useRef<string | null>(null);
  const addressRef = useRef(address);
  addressRef.current = address;
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);

  const currentToken = useCallback((wallet: string) => readToken(wallet) ?? (tokenRef.current ? validFor(tokenRef.current, wallet) : null), []);

  const expire = useCallback(() => {
    storeToken(null);
    tokenRef.current = null;
    setAuthed(false);
    setBusy(false);
    setRows(null);
    setNote({ text: "Session expired — Show again", bad: false });
  }, []);

  // A different wallet (or a disconnect) must not keep the previous admin's numbers, panel or token on screen.
  useEffect(() => {
    tokenRef.current = null;
    setOpen(false);
    setBusy(false);
    setRows(null);
    setNote(null);
    setAuthed(Boolean(address && readToken(address)));
  }, [address]);

  // Polls while a token exists: every minute with the panel open, every 5 minutes for the pill alone. Neither runs
  // while the tab is hidden, and a response that lands after the effect was torn down (wallet switch, close) is dropped.
  useEffect(() => {
    if (!authed || !address) return;
    const ctl = new AbortController();
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      const token = currentToken(address);
      if (!token) return expire();
      try {
        const res = await fetch("/api/admin/rpc-usage", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: ctl.signal });
        if (ctl.signal.aborted) return;
        if (res.status === 401) return expire();
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as { accounts: Row[]; fetchedAt: string };
        if (ctl.signal.aborted) return;
        setRows(json.accounts);
        setFetchedAt(new Date(json.fetchedAt));
        setNote(null);
      } catch {
        if (!ctl.signal.aborted) setNote({ text: "Couldn't load usage. Retrying.", bad: true });
      }
    };
    tick();
    const id = setInterval(tick, open ? OPEN_POLL_MS : PILL_POLL_MS);
    const onVisible = () => void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      ctl.abort();
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [authed, open, address, currentToken, expire]);

  // Escape and a click outside both close the panel.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        pillRef.current?.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  const signIn = async () => {
    const wallet = address;
    if (!wallet || busy) return;
    setNote(null);
    if (currentToken(wallet)) return setAuthed(true);
    setBusy(true);
    try {
      const timestamp = Date.now();
      const signature = await signMessageAsync({ message: buildAdminSignPayload(timestamp) });
      const res = await fetch("/api/admin/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet, signature, timestamp }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const { token } = (await res.json()) as { token: string };
      if (addressRef.current !== wallet) return; // switched wallets while signing
      tokenRef.current = token;
      storeToken(token);
      setAuthed(true);
    } catch {
      if (addressRef.current === wallet) setNote({ text: "Sign-in didn't complete", bad: true });
    } finally {
      if (addressRef.current === wallet) setBusy(false);
    }
  };

  const togglePill = () => {
    if (open) return setOpen(false);
    setOpen(true);
    if (!authed) void signIn();
  };

  if (!isAdmin) return null;

  const pcts = (rows ?? []).map((r) => r.percentUsed).filter((p): p is number => p !== null);
  const worst = pcts.length ? Math.max(...pcts) : null;
  const anyError = (rows ?? []).some((r) => r.error);

  return (
    // 72px clears the fixed nav (about 65px with the wallet button, 55px on a phone without it).
    <div ref={rootRef} className="fixed top-[calc(var(--nav-h,64px)+44px)] right-4 z-[60] flex flex-col items-end gap-2 text-[13px]">
      <button
        ref={pillRef}
        type="button"
        onClick={togglePill}
        aria-expanded={open}
        aria-controls={PANEL_ID}
        aria-haspopup="dialog"
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border bg-panel/95 backdrop-blur-md shadow-panel text-xs font-bold uppercase tracking-wide hover:border-silver ${worst !== null ? PILL[level(worst)] : "text-cream border-line"}`}
      >
        {worst !== null ? `RPC ${Math.round(worst)}%` : "RPC usage"}
        {anyError && (
          <>
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-down" />
            <span className="sr-only">, an account has an error</span>
          </>
        )}
      </button>

      {open && (
        <div
          id={PANEL_ID}
          role="dialog"
          aria-label="RPC usage"
          className="w-[min(92vw,380px)] max-h-[70vh] overflow-auto rounded-panel border border-line bg-panel shadow-panel px-4 py-3 text-cream"
        >
          {authed ? (
            <>
              {rows === null ? (
                <p className="py-2 text-silver">Loading…</p>
              ) : rows.length === 0 ? (
                <p className="py-2 text-silver">No Alchemy accounts configured (ALCHEMY_USAGE_ACCOUNTS).</p>
              ) : (
                <ul className="divide-y divide-line">
                  {rows.map((r) => <UsageRow key={r.label} row={r} />)}
                </ul>
              )}
              {note && <p role="alert" className={`pt-1 ${note.bad ? "text-down" : "text-silver"}`}>{note.text}</p>}
            </>
          ) : busy ? (
            <p className="py-2 text-silver">Waiting for your wallet signature…</p>
          ) : (
            <div className="py-2 flex items-center justify-between gap-3 flex-wrap">
              <span className={note?.bad ? "text-down" : "text-silver"}>{note?.text ?? "Sign in to see usage"}</span>
              <button type="button" onClick={() => void signIn()} className="text-xs font-bold uppercase tracking-wide px-3 py-1 rounded-full border border-line text-cream hover:border-silver">
                Show again
              </button>
            </div>
          )}
          <div className="flex items-center justify-between gap-3 pt-2 text-xs text-silver">
            <span>{authed && fetchedAt ? `updated ${fetchedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}</span>
            <button type="button" onClick={() => { setOpen(false); pillRef.current?.focus(); }} className="font-bold uppercase tracking-wide px-3 py-1 rounded-full border border-line text-cream hover:border-silver">
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
