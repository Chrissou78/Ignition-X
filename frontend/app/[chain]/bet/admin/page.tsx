"use client";

// PROBETS ops.
//
// Four jobs, in the order they matter: keep the fixtures and settlements
// current, open markets, settle the ones the scoreboard can't answer, and pay
// people out.
//
// The number that deserves the most attention is at the top of the payouts
// section: what the custodial wallet MUST be holding. It is the sum of every
// user balance plus the platform's accrued fees. If the real wallet is below
// it, PROBETS is insolvent — and because nothing on-chain enforces the
// balances, that figure is the only thing that would say so.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { notFound, useParams } from "next/navigation";
import { useAccount, useSignMessage } from "wagmi";
import { getChainConfig, ChainUiConfig } from "@/config/chains";
import { buildAdminSignPayload } from "@/lib/adminAuth";
import { useIsAdminWallet } from "@/hooks/useIsAdminWallet";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { CustodyPanel } from "@/components/probets/CustodyPanel";
import { MarketView, MARKET_KINDS, MarketKind, WorkerReport } from "@/lib/probets/types";
import { PB, panelStyle, fmtEth, fmtKickoff } from "@/lib/probets/theme";

type Auth = { wallet: string; signature: string; timestamp: number };

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data as T;
}

export default function ProbetsAdminPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const { address, status } = useAccount();
  const isAdmin = useIsAdminWallet(address);
  const { signMessageAsync } = useSignMessage();
  const [auth, setAuth] = useState<Auth | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const attemptedFor = useRef<string | null>(null);

  // Same auto-sign-on-connect pattern as /admin — one signature unlocks the
  // console, and every route it calls re-checks it server-side anyway.
  useEffect(() => {
    // Only once wagmi says "connected". While it is still "reconnecting" from
    // the saved session the address is already there but the connector is the
    // plain object restored from storage, and signing throws
    // "connector.getChainId is not a function".
    if (status !== "connected") return;
    if (!address || !isAdmin) return;
    if (auth?.wallet === address) return;
    if (attemptedFor.current === address) return;
    attemptedFor.current = address;

    (async () => {
      try {
        const timestamp = Date.now();
        const signature = await signMessageAsync({ message: buildAdminSignPayload(timestamp) });
        setAuth({ wallet: address, signature, timestamp });
      } catch (err: any) {
        setAuthError(err?.shortMessage ?? err?.message ?? "Failed to confirm access");
        attemptedFor.current = null;
      }
    })();
  }, [address, status, auth, signMessageAsync, isAdmin]);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-4">
        <h1 className="font-display font-black uppercase text-2xl text-white">
          PRO<span style={{ color: PB.orange }}>BETS</span> ops
        </h1>

        {!address ? (
          <div className="rounded-panel border p-5" style={panelStyle}>
            <ConnectWalletButton size="lg" />
          </div>
        ) : !auth ? (
          <div className="rounded-panel border p-5 text-sm" style={{ ...panelStyle, color: PB.ink }}>
            {isAdmin ? "Confirming access…" : "This wallet doesn't have ops access."}
            {authError && <p className="text-xs text-red-400 mt-2">{authError}</p>}
          </div>
        ) : (
          <>
            <SyncPanel auth={auth} />
            <CreateMarketPanel auth={auth} />
            <SettlePanel auth={auth} />
            <PayoutPanel chain={chainConfig} auth={auth} />
            <CustodyPanel chain={chainConfig} auth={auth} />
          </>
        )}
      </main>
    </PageChrome>
  );
}

// ---------------------------------------------------------------------------

function SyncPanel({ auth }: { auth: Auth }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{
    lastRunAt: string | null;
    lastReason: string | null;
    feedFailingSince: string | null;
    report: WorkerReport | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      setStatus(await post("/api/probets/admin/sync", auth));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
    // auth changes only when the operator re-signs; refreshing then is right.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth]);

  // The worker ticks every minute. Five minutes of silence means it is not
  // running, which the operator needs to see before anything else here.
  const stale = status?.lastRunAt ? Date.now() - Date.parse(status.lastRunAt) > 5 * 60_000 : true;
  const report = status?.report ?? null;

  return (
    <section className="rounded-panel border p-4 space-y-2" style={panelStyle}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-black uppercase tracking-wide text-white">Worker</h2>
          <p className="text-[11px]" style={{ color: PB.ink }}>
            Fixtures, automatic markets, close times and settlement run in the PROBETS worker (PM2 process
            hoodxchange-probets), every minute. This shows its last run.
          </p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={busy}
          className="px-4 py-2 rounded-full text-sm font-black uppercase shrink-0 disabled:opacity-40"
          style={{ background: PB.orange, color: PB.navyDeep }}
        >
          {busy ? "Loading…" : "Refresh"}
        </button>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}
      {status && stale && (
        <p className="text-xs text-amber-400">
          {status.lastRunAt
            ? `The worker last ran ${new Date(status.lastRunAt).toLocaleString()} — it looks stopped. Check pm2 status.`
            : "The worker has never run. Start it with pm2 (see docs/probets-worker.md)."}
        </p>
      )}
      {status?.feedFailingSince && (
        <p className="text-xs text-amber-400">
          The ESPN scoreboard has been failing since {new Date(status.feedFailingSince).toLocaleString()}.
        </p>
      )}
      {report && (
        <div className="text-xs space-y-1" style={{ color: PB.ink }}>
          <div style={{ color: PB.gold }}>
            {new Date(report.ranAt).toLocaleTimeString()} — {report.scoreboardPulled ? "pulled the scoreboard" : "skipped the scoreboard"}:{" "}
            {report.reason}. Next real work {report.nextDue}.
          </div>
          <div>
            {report.fixturesUpserted} fixtures refreshed · {report.marketsOpened} opened · {report.closeTimesMoved} close
            times moved · {report.lateBetsRefunded} late bets refunded · {report.marketsClosed} closed ·{" "}
            {report.settled.length} settled · {report.voided.length} voided
          </div>
          {report.voided.map((v) => (
            <div key={v.marketId} className="text-amber-400">
              Market {v.marketId} voided — one side held {(v.topShare * 100).toFixed(1)}% of a {fmtEth(v.poolEth)} pot.
              Every stake refunded.
            </div>
          ))}
          {report.settled.map((s) => (
            <div key={s.marketId} className="text-white">
              Market {s.marketId} → {s.outcome} <span style={{ color: PB.ink }}>({s.source})</span>
            </div>
          ))}
          {report.leaguesFailed.length > 0 && (
            <div className="text-amber-400">Feed unavailable for: {report.leaguesFailed.join(", ")}</div>
          )}
          {report.problems.map((p, i) => (
            <div key={i} className="text-red-400">{p}</div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

function CreateMarketPanel({ auth }: { auth: Auth }) {
  const [kind, setKind] = useState<MarketKind>("moneyline");
  const [eventRowId, setEventRowId] = useState("");
  const [line, setLine] = useState("");
  const [token, setToken] = useState("");
  const [tokens, setTokens] = useState("");
  const [question, setQuestion] = useState("");
  const [outcomes, setOutcomes] = useState("");
  const [closesAt, setClosesAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const isGame = kind === "moneyline" || kind === "first_score" || kind === "total_touchdowns";

  const events = useQuery<{ events: any[] }>({
    queryKey: ["probetsStoredEvents"],
    queryFn: async () => (await fetch("/api/probets/events")).json(),
    enabled: isGame,
  });

  const meta = MARKET_KINDS.find((k) => k.key === kind)!;

  async function create() {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await post<{ marketId: number }>("/api/probets/admin/markets", {
        ...auth,
        kind,
        eventRowId: eventRowId ? Number(eventRowId) : undefined,
        line: line ? Number(line) : undefined,
        token: token.trim() || undefined,
        tokens: tokens
          .split(/[\s,]+/)
          .map((t) => t.trim())
          .filter(Boolean),
        question: question.trim() || undefined,
        outcomes: outcomes
          .split("\n")
          .map((o) => o.trim())
          .filter(Boolean),
        closesAt: closesAt ? new Date(closesAt).toISOString() : undefined,
      });
      setOk(`Market ${res.marketId} is live.`);
      setQuestion("");
      setOutcomes("");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const input = "w-full bg-transparent border rounded-lg px-3 py-2 text-sm text-white";
  const inputStyle = { borderColor: `${PB.gold}44` };

  return (
    <section className="rounded-panel border p-4 space-y-3" style={panelStyle}>
      <h2 className="text-sm font-black uppercase tracking-wide text-white">Open a market</h2>

      <div className="flex flex-wrap gap-2">
        {MARKET_KINDS.map((k) => (
          <button
            key={k.key}
            type="button"
            onClick={() => setKind(k.key)}
            className="px-3 py-1.5 rounded-full text-xs font-bold border"
            style={
              kind === k.key
                ? { background: PB.orange, borderColor: PB.orange, color: PB.navyDeep }
                : { borderColor: `${PB.gold}44`, color: PB.ink }
            }
          >
            {k.label}
          </button>
        ))}
      </div>

      <p className="text-[11px]" style={{ color: meta.auto ? PB.gold : "#FBBF24" }}>
        {meta.hint}
      </p>

      {isGame && (
        <>
          <select
            value={eventRowId}
            onChange={(e) => setEventRowId(e.target.value)}
            className={input}
            style={inputStyle}
          >
            <option value="" className="bg-[#181D23]">
              Pick a fixture…
            </option>
            {(events.data?.events ?? []).map((e) => (
              <option key={e.id} value={e.id} className="bg-[#181D23]">
                {e.league === "nfl" ? "NFL" : "NCAA"} · {e.away_team} at {e.home_team} · {fmtKickoff(e.starts_at)}
              </option>
            ))}
          </select>
          <p className="text-[11px]" style={{ color: PB.ink }}>
            Betting closes at kickoff automatically — that isn&rsquo;t adjustable, and shouldn&rsquo;t be.
          </p>
          {kind === "total_touchdowns" && (
            <input
              value={line}
              onChange={(e) => setLine(e.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="Touchdown line, e.g. 5.5"
              className={input}
              style={inputStyle}
            />
          )}
        </>
      )}

      {!isGame && (
        <input
          type="datetime-local"
          value={closesAt}
          onChange={(e) => setClosesAt(e.target.value)}
          className={input}
          style={inputStyle}
        />
      )}

      {kind === "token_bonds" && (
        <input
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Token address (must be launched here, and not yet bonded)"
          className={`${input} font-mono`}
          style={inputStyle}
        />
      )}

      {kind === "next_bond" && (
        <textarea
          value={tokens}
          onChange={(e) => setTokens(e.target.value)}
          placeholder="Two or more token addresses, one per line"
          rows={3}
          className={`${input} font-mono`}
          style={inputStyle}
        />
      )}

      {kind === "custom" && (
        <>
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="The question, as a bettor will read it"
            className={input}
            style={inputStyle}
          />
          <textarea
            value={outcomes}
            onChange={(e) => setOutcomes(e.target.value)}
            placeholder="One outcome per line"
            rows={3}
            className={input}
            style={inputStyle}
          />
        </>
      )}

      {error && <p className="text-xs text-red-400">{error}</p>}
      {ok && <p className="text-xs" style={{ color: PB.gold }}>{ok}</p>}

      <button
        type="button"
        onClick={create}
        disabled={busy}
        className="px-4 py-2 rounded-full text-sm font-black uppercase disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "Opening…" : "Open market"}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------------------

function SettlePanel({ auth }: { auth: Auth }) {
  const markets = useQuery<{ markets: MarketView[] }>({
    queryKey: ["probetsAdminMarkets"],
    queryFn: async () => (await fetch("/api/probets/markets?status=all")).json(),
    refetchInterval: 30_000,
  });

  const unsettled = useMemo(
    () => (markets.data?.markets ?? []).filter((m) => m.status === "open" || m.status === "closed"),
    [markets.data]
  );

  return (
    <section className="rounded-panel border p-4 space-y-3" style={panelStyle}>
      <h2 className="text-sm font-black uppercase tracking-wide text-white">Settle by hand</h2>
      <p className="text-[11px]" style={{ color: PB.ink }}>
        For the questions the scoreboard can&rsquo;t answer. Settling pays winners immediately and can&rsquo;t be
        undone, so say where the result came from — that note is the record if anyone queries it.
      </p>

      {unsettled.length === 0 ? (
        <p className="text-xs" style={{ color: PB.ink }}>Nothing waiting.</p>
      ) : (
        unsettled.map((m) => <SettleRow key={m.id} market={m} auth={auth} onDone={() => markets.refetch()} />)
      )}
    </section>
  );
}

function SettleRow({ market, auth, onDone }: { market: MarketView; auth: Auth; onDone: () => void }) {
  const [outcomeId, setOutcomeId] = useState("");
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function settle(voiding: boolean) {
    setBusy(true);
    setError(null);
    try {
      await post("/api/probets/admin/settle", {
        ...auth,
        marketId: market.id,
        winningOutcomeId: voiding ? null : Number(outcomeId),
        source,
      });
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border rounded-xl p-3 space-y-2" style={{ borderColor: `${PB.gold}22` }}>
      <div className="text-sm text-white">{market.question}</div>
      <div className="text-[11px]" style={{ color: PB.ink }}>
        {fmtEth(market.poolEth)} in the pot · closes {fmtKickoff(market.closesAt)} · {market.status}
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          value={outcomeId}
          onChange={(e) => setOutcomeId(e.target.value)}
          className="bg-transparent border rounded-lg px-2 py-1.5 text-xs text-white"
          style={{ borderColor: `${PB.gold}44` }}
        >
          <option value="" className="bg-[#181D23]">Winning outcome…</option>
          {market.outcomes.map((o) => (
            <option key={o.id} value={o.id} className="bg-[#181D23]">
              {o.label} ({fmtEth(o.stakeEth, 3)})
            </option>
          ))}
        </select>
        <input
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="Where the result came from"
          className="flex-1 min-w-[12rem] bg-transparent border rounded-lg px-2 py-1.5 text-xs text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
        <button
          type="button"
          disabled={busy || !outcomeId || !source.trim()}
          onClick={() => settle(false)}
          className="px-3 py-1.5 rounded-full text-xs font-black uppercase disabled:opacity-40"
          style={{ background: PB.orange, color: PB.navyDeep }}
        >
          Settle
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => settle(true)}
          className="px-3 py-1.5 rounded-full text-xs font-bold border disabled:opacity-40"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
          title="Refund every stake in full, no fee"
        >
          Void
        </button>
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function PayoutPanel({ chain, auth }: { chain: ChainUiConfig; auth: Auth }) {
  const queue = useQuery<{
    withdrawals: any[];
    owedToUsersEth: number;
    platformFeesEth: number;
    custodyRequiredEth: number;
  }>({
    queryKey: ["probetsWithdrawals", auth.timestamp],
    queryFn: async () => {
      const q = new URLSearchParams({
        wallet: auth.wallet,
        signature: auth.signature,
        timestamp: String(auth.timestamp),
      });
      const res = await fetch(`/api/probets/admin/withdrawals?${q}`);
      if (!res.ok) throw new Error("Unauthorized");
      return res.json();
    },
    refetchInterval: 30_000,
  });

  const [hashes, setHashes] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  async function act(id: number, action: "paid" | "reject") {
    setError(null);
    try {
      await post("/api/probets/admin/withdrawals", { ...auth, chainId: chain.chainId, id, action, txHash: hashes[id] });
      queue.refetch();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const pending = (queue.data?.withdrawals ?? []).filter((w) => w.status === "pending");

  return (
    <section className="rounded-panel border p-4 space-y-3" style={panelStyle}>
      <h2 className="text-sm font-black uppercase tracking-wide text-white">Payout queue</h2>
      <p className="text-[11px]" style={{ color: PB.ink }}>
        {fmtEth(queue.data?.owedToUsersEth ?? 0)} owed to players. Send each payout in ETH, the exact amount, from the PROBETS wallet, then record
        the hash — the transaction is checked on-chain against the amount and address, and the balance was already debited when it was requested. Custody is reconciled below.
      </p>

      {error && <p className="text-xs text-red-400">{error}</p>}

      {pending.length === 0 ? (
        <p className="text-xs" style={{ color: PB.ink }}>No payouts waiting.</p>
      ) : (
        pending.map((w) => (
          <div key={w.id} className="border rounded-xl p-3 space-y-2" style={{ borderColor: `${PB.gold}22` }}>
            <div className="text-sm text-white">
              {fmtEth(Number(w.amount_eth))}
            </div>
            <div className="text-[11px] font-mono break-all" style={{ color: PB.ink }}>
              to {w.payout_address} · from {w.wallet_address}
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                value={hashes[w.id] ?? ""}
                onChange={(e) => setHashes({ ...hashes, [w.id]: e.target.value })}
                placeholder="Payout tx hash"
                className="flex-1 min-w-[14rem] bg-transparent border rounded-lg px-2 py-1.5 text-xs text-white font-mono"
                style={{ borderColor: `${PB.gold}44` }}
              />
              <button
                type="button"
                disabled={!/^0x[0-9a-fA-F]{64}$/.test(hashes[w.id] ?? "")}
                onClick={() => act(w.id, "paid")}
                className="px-3 py-1.5 rounded-full text-xs font-black uppercase disabled:opacity-40"
                style={{ background: PB.orange, color: PB.navyDeep }}
              >
                Mark paid
              </button>
              <button
                type="button"
                onClick={() => act(w.id, "reject")}
                className="px-3 py-1.5 rounded-full text-xs font-bold border"
                style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
                title="Returns the money to their balance"
              >
                Reject
              </button>
            </div>
          </div>
        ))
      )}
    </section>
  );
}

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className="border rounded-xl px-2 py-2" style={{ borderColor: `${PB.gold}22` }}>
      <div className="text-[10px] uppercase tracking-wider" style={{ color: PB.ink }}>
        {label}
      </div>
      <div className="font-display font-black text-lg" style={{ color: highlight ? PB.gold : "#fff" }}>
        {value}
      </div>
    </div>
  );
}
