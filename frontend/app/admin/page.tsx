"use client";

// Ops-only fee/verification diagnostics across every launched project.
// Deliberately not linked from the public Nav and not chain-scoped (a
// launch spans whichever chain it's on, so this lists all of them
// together) — reachable only by whoever knows the URL and controls a
// wallet in ADMIN_WALLETS.
import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { PageChrome } from "@/components/ui/PageChrome";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";

interface AdminProject {
  id: number;
  token_address: string;
  position_id: number;
  pool_address: string;
  name: string;
  symbol: string;
  timestamp: string;
  chains: { slug: string; name: string } | null;
  fee_locker_positions: { staking_pool_address: string | null } | null;
}

interface FeeDiagnostic {
  exists: boolean;
  lifetime: {
    totalTokenBurned: string;
    burnCount: string;
    totalTokenClaimedToStaking: string;
    totalWethClaimedToStaking: string;
    totalWethClaimedToPlatform: string;
    claimCount: string;
  };
  pending?: { weth: string; token: string; aboveThreshold: boolean; thresholdEth: string };
  pendingCheckFailed?: string;
  verification: { token: boolean; stakingPool: boolean | null };
}

async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data as T;
}

export default function AdminPage() {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();

  const [auth, setAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [loadingList, setLoadingList] = useState(false);

  const [selected, setSelected] = useState<AdminProject | null>(null);
  const [diagnostic, setDiagnostic] = useState<FeeDiagnostic | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [claiming, setClaiming] = useState(false);
  const [claimResult, setClaimResult] = useState<{ hash: string; status: string } | null>(null);

  async function handleUnlock() {
    if (!address) return;
    setUnlocking(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const message = `HoodXchange admin access\ntimestamp:${timestamp}`;
      const signature = await signMessageAsync({ message });
      const nextAuth = { wallet: address, signature, timestamp };
      setAuth(nextAuth);
      await loadProjects(nextAuth);
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Failed to unlock");
    } finally {
      setUnlocking(false);
    }
  }

  async function loadProjects(a: { wallet: string; signature: string; timestamp: number }) {
    setLoadingList(true);
    setError(null);
    try {
      const res = await apiPost<{ projects: AdminProject[] }>("/api/admin/projects", a);
      setProjects(res.projects);
    } catch (err: any) {
      setError(err?.message ?? "Failed to load projects");
    } finally {
      setLoadingList(false);
    }
  }

  async function loadDiagnostic(project: AdminProject, a: { wallet: string; signature: string; timestamp: number }) {
    setLoadingDetail(true);
    setError(null);
    try {
      const res = await apiPost<FeeDiagnostic>("/api/admin/projects/fees", {
        ...a,
        chainSlug: project.chains?.slug,
        tokenAddress: project.token_address,
        positionId: project.position_id,
        stakingPoolAddress: project.fee_locker_positions?.staking_pool_address,
      });
      setDiagnostic(res);
    } catch (err: any) {
      setError(err?.message ?? "Failed to load fee diagnostic");
    } finally {
      setLoadingDetail(false);
    }
  }

  async function handleSelect(project: AdminProject) {
    if (!auth) return;
    setSelected(project);
    setDiagnostic(null);
    setClaimResult(null);
    await loadDiagnostic(project, auth);
  }

  async function handleClaim() {
    if (!auth || !selected) return;
    setClaiming(true);
    setClaimResult(null);
    setError(null);
    try {
      const res = await apiPost<{ hash: string; status: string }>("/api/admin/projects/claim", {
        ...auth,
        chainSlug: selected.chains?.slug,
        positionId: selected.position_id,
      });
      setClaimResult(res);
      // Refresh the diagnostic (lifetime/pending numbers) without wiping
      // the claim result banner the way handleSelect's reset would.
      await loadDiagnostic(selected, auth);
    } catch (err: any) {
      setError(err?.message ?? "Claim failed");
    } finally {
      setClaiming(false);
    }
  }

  return (
    <PageChrome>
      <main className="max-w-5xl mx-auto px-4 pt-16 pb-16 space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <h1 className="font-display font-black uppercase text-2xl">Ops: project fee diagnostics</h1>
          {/* This page only ever covered per-project fee diagnostics/claiming.
              Contract owner state, setters, renounce-ownership, and platform
              fee-wallet balances all live at a separate URL — link both ways
              so neither reads as a dead end. */}
          <a href="/admin/contracts" className="text-xs font-bold uppercase tracking-wide text-green hover:underline">
            Contracts &amp; fee wallets →
          </a>
        </div>

        {!address ? (
          <Panel><ConnectWalletButton size="lg" /></Panel>
        ) : !auth ? (
          <Panel>
            <p className="text-sm text-muted mb-3">Sign a message to confirm this wallet has ops access.</p>
            <Button onClick={handleUnlock} disabled={unlocking}>{unlocking ? "Confirm in wallet…" : "Unlock"}</Button>
          </Panel>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Panel>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-bold uppercase tracking-wide text-muted">Projects</h2>
                <button onClick={() => loadProjects(auth)} className="text-xs text-green hover:underline">
                  {loadingList ? "Loading…" : "Refresh"}
                </button>
              </div>
              <div className="space-y-1 max-h-[70vh] overflow-y-auto">
                {projects.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => handleSelect(p)}
                    className={`w-full text-left px-3 py-2 rounded-lg border text-sm transition-colors ${
                      selected?.id === p.id ? "border-green bg-green/10" : "border-line hover:border-green/50"
                    }`}
                  >
                    <div className="flex justify-between">
                      <span className="font-bold text-cream">{p.name} <span className="text-muted font-mono">${p.symbol}</span></span>
                      <span className="text-xs text-muted">{p.chains?.name ?? "?"}</span>
                    </div>
                    <div className="text-xs font-mono text-muted truncate">{p.token_address}</div>
                  </button>
                ))}
                {projects.length === 0 && !loadingList && <p className="text-xs text-muted">No projects loaded.</p>}
              </div>
            </Panel>

            <Panel>
              <h2 className="text-sm font-bold uppercase tracking-wide text-muted mb-3">Diagnostic</h2>
              {!selected && <p className="text-xs text-muted">Select a project on the left.</p>}
              {selected && loadingDetail && <p className="text-xs text-muted">Loading…</p>}
              {selected && diagnostic && (
                <div className="space-y-4 text-sm">
                  <div>
                    <div className="font-bold text-cream mb-1">{selected.name} (${selected.symbol})</div>
                    <div className="text-xs font-mono text-muted break-all">{selected.token_address}</div>
                  </div>

                  <div className="flex gap-4 text-xs">
                    <span className={diagnostic.verification.token ? "text-green-lite" : "text-red-400"}>
                      Token: {diagnostic.verification.token ? "verified" : "NOT verified"}
                    </span>
                    {diagnostic.verification.stakingPool !== null && (
                      <span className={diagnostic.verification.stakingPool ? "text-green-lite" : "text-red-400"}>
                        StakingPool: {diagnostic.verification.stakingPool ? "verified" : "NOT verified"}
                      </span>
                    )}
                  </div>

                  <div className="border-t border-line pt-3 space-y-1">
                    <div className="text-xs uppercase tracking-wide text-muted font-bold mb-1">Lifetime collected</div>
                    <div className="flex justify-between"><span className="text-muted">Token burned</span><span className="font-mono">{diagnostic.lifetime.totalTokenBurned}</span></div>
                    <div className="flex justify-between"><span className="text-muted">Burn events</span><span className="font-mono">{diagnostic.lifetime.burnCount}</span></div>
                    <div className="flex justify-between"><span className="text-muted">Token → staking</span><span className="font-mono">{diagnostic.lifetime.totalTokenClaimedToStaking}</span></div>
                    <div className="flex justify-between"><span className="text-muted">WETH → staking</span><span className="font-mono">{diagnostic.lifetime.totalWethClaimedToStaking}</span></div>
                    <div className="flex justify-between"><span className="text-muted">WETH → platform</span><span className="font-mono">{diagnostic.lifetime.totalWethClaimedToPlatform}</span></div>
                    <div className="flex justify-between"><span className="text-muted">Claim events</span><span className="font-mono">{diagnostic.lifetime.claimCount}</span></div>
                  </div>

                  {diagnostic.pending && (
                    <div className="border-t border-line pt-3 space-y-1">
                      <div className="text-xs uppercase tracking-wide text-muted font-bold mb-1">Currently pending (uncollected)</div>
                      <div className="flex justify-between"><span className="text-muted">WETH-side</span><span className="font-mono">{diagnostic.pending.weth}</span></div>
                      <div className="flex justify-between"><span className="text-muted">Token-side</span><span className="font-mono">{diagnostic.pending.token}</span></div>
                      <p className={`text-xs ${diagnostic.pending.aboveThreshold ? "text-amber-400" : "text-muted"}`}>
                        {diagnostic.pending.aboveThreshold
                          ? `Above the ${diagnostic.pending.thresholdEth} ETH auto-claim threshold — should be picked up on the next fee-claimer run. If it's stayed like this across several runs, something's failing silently.`
                          : `Below the ${diagnostic.pending.thresholdEth} ETH auto-claim threshold — normal, not enough accrued yet.`}
                      </p>
                    </div>
                  )}
                  {diagnostic.pendingCheckFailed && (
                    <p className="text-xs text-red-400 border-t border-line pt-3">
                      Pending-fee check failed: {diagnostic.pendingCheckFailed}
                    </p>
                  )}
                  {diagnostic.exists && (
                    <div className="border-t border-line pt-3 space-y-1">
                      <button
                        type="button"
                        onClick={handleClaim}
                        disabled={claiming}
                        className="text-xs font-bold uppercase tracking-wide border border-amber-400/40 rounded-full px-3 py-2 text-amber-400 hover:border-amber-400 transition-colors disabled:opacity-50"
                      >
                        {claiming ? "Claiming…" : "Claim now (manual)"}
                      </button>
                      <p className="text-[11px] text-muted">
                        Forces collectAndDistribute() via the same keeper wallet the scheduled job uses — works even below threshold or if the pending-fee preview above failed; real on-chain tx and gas cost.
                      </p>
                    </div>
                  )}
                  {claimResult && (
                    <div className={`border-t border-line pt-3 text-xs ${claimResult.status === "success" ? "text-green-lite" : "text-red-400"}`}>
                      Claim tx {claimResult.status}:{" "}
                      {(() => {
                        const explorerUrl = selected?.chains ? getChainConfig(selected.chains.slug)?.explorerUrl : undefined;
                        return explorerUrl ? (
                          <a href={`${explorerUrl}/tx/${claimResult.hash}`} target="_blank" rel="noreferrer" className="underline break-all">
                            {claimResult.hash}
                          </a>
                        ) : (
                          <span className="break-all">{claimResult.hash}</span>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}
            </Panel>
          </div>
        )}

        {error && <p className="text-sm text-red-400">{error}</p>}
      </main>
    </PageChrome>
  );
}
