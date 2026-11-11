"use client";

// Single admin entry point — ONE wallet signature unlocks both "folders":
// per-project fee diagnostics/claiming, and platform contract owner state
// + fee-wallet balance monitoring. These used to be two separate pages
// (/admin and /admin/contracts) each requiring their own sign-in, which
// read as "the new work didn't happen" when someone only ever checked one
// of the two URLs. /admin/contracts now just redirects here.
import { useEffect, useRef, useState } from "react";
import { useAccount, useSignMessage, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { RewardModePanel } from "@/components/admin/RewardModePanel";
import { CtoPanel } from "@/components/admin/CtoPanel";
import { V2ProjectPanel } from "@/components/admin/V2ProjectPanel";
import { RewardSettingsPanel } from "@/components/admin/RewardSettingsPanel";
import { PendingOwnershipPanel } from "@/components/admin/PendingOwnershipPanel";
import { parseEther } from "viem";
import { Flame } from "lucide-react";
import { getChainConfig } from "@/config/chains";
import { liveChains } from "@/lib/chainRegistry";
import { disperseAbi, feeLockerAbi, launchFactoryAbi, liquidityFeeRouterAbi, platformFeeRouterV2Abi, tokenLockerAbi } from "@/config/abis";
import { buildAdminSignPayload } from "@/lib/adminAuth";
import { useIsAdminWallet } from "@/hooks/useIsAdminWallet";
import { PageChrome } from "@/components/ui/PageChrome";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { CopyIconButton } from "@/components/CopyableAddress";

// ---------- shared ----------

async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data as T;
}

function short(addr: string | null | undefined) {
  if (!addr) return "—";
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function isAddressLike(value: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(value);
}

function fmtUsd(v: number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return v.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: v < 1 ? 4 : 2 });
}

// ================= Folder 1: Project fee diagnostics =================

interface AdminProject {
  id: number;
  token_address: string;
  // Null for an Ignition X V2 launch (no FeeLocker position, no V3 pool).
  position_id: number | null;
  pool_address: string | null;
  // Present only when V2 is enabled (the list selects them then): version 2 marks a V2 launch, whose takeover is
  // run in the Safe, not from this page.
  version?: 1 | 2;
  pool_id?: string | null;
  pair_symbol?: string | null;
  // Needed to deploy a CreatorFeeVault for an existing launch: the vault
  // is constructed with the wallet entitled to claim, and there is nothing
  // on-chain to derive it from after the fact.
  creator: string;
  name: string;
  symbol: string;
  timestamp: string;
  // Where the LP fees go now, and the community takeover if there was one.
  fee_mode: "stakers" | "creator" | null;
  cto_at: string | null;
  cto_reason: string | null;
  chains: { slug: string; name: string } | null;
  fee_locker_positions: { staking_pool_address: string | null } | null;
  rugged_launches: { reason: string | null; flagged_by: string; flagged_at: string } | null;
  hidden_launches: { hidden_by: string; hidden_at: string } | null;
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

/** The admin lists' chain filter: every chain by default, or one live chain. */
function AdminChainSelect({ value, onChange }: { value: string; onChange: (slug: string) => void }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label="Filter by chain"
      className="bg-transparent border border-line rounded px-2 py-1 text-xs text-cream"
    >
      <option value="all" className="bg-black">All chains</option>
      {liveChains().map((c) => (
        <option key={c.slug} value={c.slug} className="bg-black">{c.name}</option>
      ))}
    </select>
  );
}

function ProjectsFolder({ auth, onError }: { auth: { wallet: string; signature: string; timestamp: number }; onError: (msg: string) => void }) {
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selected, setSelected] = useState<AdminProject | null>(null);
  const [diagnostic, setDiagnostic] = useState<FeeDiagnostic | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimResult, setClaimResult] = useState<{ hash: string; status: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [ruggedReason, setRuggedReason] = useState("");
  const [ruggingBusy, setRuggingBusy] = useState(false);
  const [hidingBusy, setHidingBusy] = useState(false);
  const [chainFilter, setChainFilter] = useState("all");

  async function loadProjects(chainSlug: string = chainFilter) {
    setLoadingList(true);
    try {
      const res = await apiPost<{ projects: AdminProject[] }>("/api/admin/projects", { ...auth, chainSlug });
      setProjects(res.projects);
      setLoaded(true);
    } catch (err: any) {
      onError(err?.message ?? "Failed to load projects");
    } finally {
      setLoadingList(false);
    }
  }

  if (!loaded && !loadingList) loadProjects();

  async function loadDiagnostic(project: AdminProject) {
    setLoadingDetail(true);
    try {
      const res = await apiPost<FeeDiagnostic>("/api/admin/projects/fees", {
        ...auth,
        chainSlug: project.chains?.slug,
        tokenAddress: project.token_address,
        positionId: project.position_id,
        stakingPoolAddress: project.fee_locker_positions?.staking_pool_address,
      });
      setDiagnostic(res);
    } catch (err: any) {
      onError(err?.message ?? "Failed to load fee diagnostic");
    } finally {
      setLoadingDetail(false);
    }
  }

  async function handleSelect(project: AdminProject) {
    setSelected(project);
    setDiagnostic(null);
    setClaimResult(null);
    setRuggedReason("");
    // The fee diagnostic reads a FeeLocker position, which a V2 launch does not have.
    if (project.version === 2) return;
    await loadDiagnostic(project);
  }

  async function handleFlagRug() {
    if (!selected) return;
    setRuggingBusy(true);
    try {
      await apiPost("/api/admin/projects/flag-rug", { ...auth, launchId: selected.id, reason: ruggedReason });
      const flagged = { reason: ruggedReason.trim() || null, flagged_by: auth.wallet, flagged_at: new Date().toISOString() };
      setSelected({ ...selected, rugged_launches: flagged });
      setProjects((prev) => prev.map((p) => (p.id === selected.id ? { ...p, rugged_launches: flagged } : p)));
      setRuggedReason("");
    } catch (err: any) {
      onError(err?.message ?? "Failed to flag project");
    } finally {
      setRuggingBusy(false);
    }
  }

  async function handleUnflagRug() {
    if (!selected) return;
    setRuggingBusy(true);
    try {
      await apiPost("/api/admin/projects/unflag-rug", { ...auth, launchId: selected.id });
      setSelected({ ...selected, rugged_launches: null });
      setProjects((prev) => prev.map((p) => (p.id === selected.id ? { ...p, rugged_launches: null } : p)));
    } catch (err: any) {
      onError(err?.message ?? "Failed to unflag project");
    } finally {
      setRuggingBusy(false);
    }
  }

  async function handleHide() {
    if (!selected) return;
    setHidingBusy(true);
    try {
      await apiPost("/api/admin/projects/hide", { ...auth, launchId: selected.id });
      const hidden = { hidden_by: auth.wallet, hidden_at: new Date().toISOString() };
      setSelected({ ...selected, hidden_launches: hidden });
      setProjects((prev) => prev.map((p) => (p.id === selected.id ? { ...p, hidden_launches: hidden } : p)));
    } catch (err: any) {
      onError(err?.message ?? "Failed to hide project");
    } finally {
      setHidingBusy(false);
    }
  }

  async function handleUnhide() {
    if (!selected) return;
    setHidingBusy(true);
    try {
      await apiPost("/api/admin/projects/unhide", { ...auth, launchId: selected.id });
      setSelected({ ...selected, hidden_launches: null });
      setProjects((prev) => prev.map((p) => (p.id === selected.id ? { ...p, hidden_launches: null } : p)));
    } catch (err: any) {
      onError(err?.message ?? "Failed to unhide project");
    } finally {
      setHidingBusy(false);
    }
  }

  async function handleClaim() {
    if (!selected) return;
    setClaiming(true);
    setClaimResult(null);
    try {
      const res = await apiPost<{ hash: string; status: string }>("/api/admin/projects/claim", {
        ...auth,
        chainSlug: selected.chains?.slug,
        positionId: selected.position_id,
      });
      setClaimResult(res);
      await loadDiagnostic(selected);
    } catch (err: any) {
      onError(err?.message ?? "Claim failed");
    } finally {
      setClaiming(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Panel>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold uppercase tracking-wide text-muted">Projects</h2>
          <div className="flex items-center gap-3">
            <AdminChainSelect value={chainFilter} onChange={(slug) => { setChainFilter(slug); setSelected(null); loadProjects(slug); }} />
            <button onClick={() => loadProjects()} className="text-xs text-ignite hover:underline">
              {loadingList ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>
        <div className="space-y-1 max-h-[70vh] overflow-y-auto">
          {projects.map((p) => (
            <button
              key={p.id}
              onClick={() => handleSelect(p)}
              className={`w-full text-left px-3 py-2 rounded-lg border text-sm transition-colors ${
                selected?.id === p.id ? "border-silver bg-white/[0.06]" : "border-line hover:border-silver/50"
              }`}
            >
              <div className="flex justify-between">
                <span className="font-bold text-cream">
                  {p.name} <span className="text-muted font-mono">${p.symbol}</span>
                  {p.rugged_launches && (
                    <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-red-400 border border-red-400/40 bg-red-400/10 rounded-full px-1.5 py-0.5 align-middle">
                      Rugged
                    </span>
                  )}
                  {p.cto_at && (
                    <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-award-gold border border-award-gold/50 bg-award-gold/[0.10] rounded-full px-1.5 py-0.5 align-middle">
                      CTO
                    </span>
                  )}
                  {p.hidden_launches && (
                    <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-muted border border-line rounded-full px-1.5 py-0.5 align-middle">
                      Hidden
                    </span>
                  )}
                </span>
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
        {selected && (diagnostic || selected.version === 2) && (
          <div className="space-y-4 text-sm">
            <div>
              <div className="font-bold text-cream mb-1">{selected.name} (${selected.symbol})</div>
              <div className="text-xs font-mono text-muted break-all">{selected.token_address}</div>
            </div>

            {selected.version === 2 && selected.chains?.slug && getChainConfig(selected.chains.slug) && (
              <V2ProjectPanel chain={getChainConfig(selected.chains.slug)!} project={selected} />
            )}

            {selected.version !== 2 && selected.chains?.slug && getChainConfig(selected.chains.slug) && (
              <RewardModePanel
                chain={getChainConfig(selected.chains.slug)!}
                tokenAddress={selected.token_address as `0x${string}`}
                poolAddress={selected.pool_address as `0x${string}` | undefined}
                positionId={selected.position_id ?? undefined}
                creator={selected.creator as `0x${string}` | undefined}
                ctoAt={selected.cto_at}
              />
            )}

            {selected.version !== 2 && selected.chains?.slug && getChainConfig(selected.chains.slug) && (
              <CtoPanel
                // Keyed by token so the form never carries one project's draft
                // reason or links over to the next project selected.
                key={selected.id}
                chain={getChainConfig(selected.chains.slug)!}
                tokenAddress={selected.token_address as `0x${string}`}
                poolAddress={selected.pool_address as `0x${string}` | undefined}
                positionId={selected.position_id ?? undefined}
                ctoAt={selected.cto_at}
                onDone={(ctoAt) => {
                  setSelected({ ...selected, cto_at: ctoAt, fee_mode: "stakers" });
                  setProjects((prev) => prev.map((p) => (p.id === selected.id ? { ...p, cto_at: ctoAt, fee_mode: "stakers" } : p)));
                }}
              />
            )}

            {selected.version !== 2 && selected.chains?.slug && getChainConfig(selected.chains.slug) && (
              <RewardSettingsPanel
                chain={getChainConfig(selected.chains.slug)!}
                tokenAddress={selected.token_address as `0x${string}`}
              />
            )}

            {diagnostic && selected.version !== 2 && (<>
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
                  <Flame size={13} className="inline mr-1" />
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

            </>)}

            <div className="border-t border-line pt-3 space-y-2">
              <div className="text-xs uppercase tracking-wide text-muted font-bold">Rug flag — shown publicly on the leaderboard</div>
              {selected.rugged_launches ? (
                <>
                  <p className="text-xs text-red-400">
                    Flagged {new Date(selected.rugged_launches.flagged_at).toLocaleString()} by {short(selected.rugged_launches.flagged_by)}
                    {selected.rugged_launches.reason ? `: ${selected.rugged_launches.reason}` : ""}
                  </p>
                  <button
                    type="button"
                    onClick={handleUnflagRug}
                    disabled={ruggingBusy}
                    className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-2 text-muted hover:border-silver hover:text-chrome transition-colors disabled:opacity-50"
                  >
                    {ruggingBusy ? "Working…" : "Remove flag"}
                  </button>
                </>
              ) : (
                <>
                  <input
                    type="text"
                    value={ruggedReason}
                    onChange={(e) => setRuggedReason(e.target.value)}
                    placeholder="Reason (optional, shown publicly)"
                    className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleFlagRug}
                    disabled={ruggingBusy}
                    className="text-xs font-bold uppercase tracking-wide border border-red-400/40 rounded-full px-3 py-2 text-red-400 hover:border-red-400 transition-colors disabled:opacity-50"
                  >
                    {ruggingBusy ? "Working…" : "Flag as rugged"}
                  </button>
                </>
              )}
            </div>

            <div className="border-t border-line pt-3 space-y-2">
              <div className="text-xs uppercase tracking-wide text-muted font-bold">Visibility — hides from every public listing</div>
              {selected.hidden_launches ? (
                <>
                  <p className="text-xs text-muted">
                    Hidden {new Date(selected.hidden_launches.hidden_at).toLocaleString()} by {short(selected.hidden_launches.hidden_by)}.
                    Doesn&rsquo;t appear on the main page, leaderboard, or anywhere else that lists launches — still fully live
                    on-chain, and reachable directly by address.
                  </p>
                  <button
                    type="button"
                    onClick={handleUnhide}
                    disabled={hidingBusy}
                    className="text-xs font-bold uppercase tracking-wide border border-silver/40 rounded-full px-3 py-2 text-chrome hover:border-silver transition-colors disabled:opacity-50"
                  >
                    {hidingBusy ? "Working…" : "Unhide"}
                  </button>
                </>
              ) : (
                <>
                  <p className="text-xs text-muted">
                    Removes this project from the main page, leaderboard, and the token-locker dropdowns — reversible any time.
                    Doesn&rsquo;t touch on-chain state or indexed history.
                  </p>
                  <button
                    type="button"
                    onClick={handleHide}
                    disabled={hidingBusy}
                    className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-2 text-muted hover:border-amber-400 hover:text-amber-400 transition-colors disabled:opacity-50"
                  >
                    {hidingBusy ? "Working…" : "Hide from public listings"}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

// ================= Folder 2: Contracts & fee wallets =================

interface ContractSnapshot {
  key: string;
  label: string;
  address: `0x${string}`;
  ownable: "none" | "single-step" | "two-step";
  owner: string | null;
  pendingOwner: string | null;
  variables: Record<string, string>;
}
interface ChainSnapshot {
  slug: string;
  name: string;
  chainId: number;
  explorerUrl: string;
  contracts: ContractSnapshot[];
}
interface EvmWalletBalance {
  chainId: number;
  name: string;
  balance: string | null;
  symbol: string;
  usd: number | null;
  explorerUrl: string | null;
}
interface CrossChainWallet {
  address: string;
  balance: number | null;
  symbol: string;
  usd: number | null;
  explorerUrl: string;
}
interface TokenHolding {
  symbol: string;
  name: string;
  address: string;
  balance: string;
  usd: number | null;
  explorerUrl: string | null;
}
interface KeeperRow {
  chainName: string;
  address: string;
  balance: number | null;
  symbol: string;
  level: "ok" | "low" | "critical" | "unknown";
  explorerUrl: string;
  error: string | null;
}

const KEEPER_LEVEL_TEXT: Record<KeeperRow["level"], { label: string; cls: string }> = {
  ok: { label: "OK", cls: "text-cream" },
  low: { label: "Low — top up soon", cls: "text-amber-400" },
  critical: { label: "Critical — fee sweeps will stop", cls: "text-down" },
  unknown: { label: "Balance unavailable", cls: "text-muted" },
};

interface FeeWalletsSnapshot {
  keeper?: KeeperRow[];
  robinhoodMultisig: {
    address: string;
    chain: string;
    balance: string | null;
    symbol: string;
    usd: number | null;
    explorerUrl: string | null;
    // ERC-20 side: WETH is always present (a zero balance is itself the
    // answer to "anything to sweep"), launched tokens only when non-zero.
    weth: TokenHolding | null;
    tokens: TokenHolding[];
    tokensChecked: number;
  };
  crossChain: {
    evm: { address: string; chains: EvmWalletBalance[] };
    solana: CrossChainWallet;
    sui: CrossChainWallet;
    tron: CrossChainWallet;
  };
}

const ABI_BY_KEY: Record<string, any> = {
  launchFactory: launchFactoryAbi,
  feeLocker: feeLockerAbi,
  disperseFee: disperseAbi,
  liquidityFeeRouter: liquidityFeeRouterAbi,
  platformFeeRouterV2: platformFeeRouterV2Abi,
  tokenLocker: tokenLockerAbi,
};

type FieldKind = "eth" | "bps" | "raw" | "address" | "seconds";
const FIELD_SETTERS: Record<string, Record<string, { setter: string; kind: FieldKind }>> = {
  launchFactory: {
    launchFee: { setter: "setLaunchFee", kind: "eth" },
    minWalletBalance: { setter: "setMinWalletBalance", kind: "eth" },
    launchCooldown: { setter: "setLaunchCooldown", kind: "seconds" },
  },
  disperseFee: {
    feeRecipient: { setter: "setFeeRecipient", kind: "address" },
    flatFee: { setter: "setFlatFee", kind: "eth" },
    transferGasLimit: { setter: "setTransferGasLimit", kind: "raw" },
  },
  liquidityFeeRouter: {
    feeRecipient: { setter: "setFeeRecipient", kind: "address" },
    liquidityFeeBps: { setter: "setLiquidityFeeBps", kind: "raw" },
  },
  platformFeeRouterV2: {
    feeRecipient: { setter: "setFeeRecipient", kind: "address" },
    swapFeeBps: { setter: "setSwapFeeBps", kind: "raw" },
  },
  feeLocker: {
    platformRecipient: { setter: "setPlatformRecipient", kind: "address" },
  },
  tokenLocker: {
    feeRecipient: { setter: "setFeeRecipient", kind: "address" },
  },
};

function parseFieldValue(kind: FieldKind, raw: string): bigint | `0x${string}` {
  switch (kind) {
    case "eth":
      return parseEther(raw.trim());
    case "seconds":
    case "raw":
    case "bps":
      return BigInt(raw.trim());
    case "address":
      return raw.trim() as `0x${string}`;
    default: {
      const _exhaustive: never = kind;
      throw new Error(`Unsupported field kind: ${String(_exhaustive)}`);
    }
  }
}

function displayValueToInputDefault(displayValue: string, kind: FieldKind): string {
  if (kind === "eth") return displayValue.replace(/\s*ETH$/, "");
  if (kind === "raw" || kind === "seconds") return displayValue.replace(/\s*(bps|s)$/, "");
  return displayValue;
}

// One editable variable row — read-only display unless a setter mapping
// exists for that field on that contract. Label sits on its own line above
// the value for address-shaped values specifically — those are long enough
// that sharing a row with the label (and an Edit button/input alongside)
// was overlapping/clipping on anything narrower than a very wide card.
function VariableRow({
  contract,
  chainId,
  fieldKey,
  displayValue,
  onDone,
}: {
  contract: ContractSnapshot;
  chainId: number;
  fieldKey: string;
  displayValue: string;
  onDone: () => void;
}) {
  const def = FIELD_SETTERS[contract.key]?.[fieldKey];
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(() => displayValueToInputDefault(displayValue, def?.kind ?? "raw"));
  const [error, setError] = useState<string | null>(null);
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();
  const { isSuccess, isLoading: waiting } = useWaitForTransactionReceipt({ hash: txHash });

  if (isSuccess && txHash) {
    setTxHash(undefined);
    setEditing(false);
    onDone();
  }

  async function submit() {
    if (!def) return;
    setError(null);
    try {
      const arg = parseFieldValue(def.kind, value);
      const hash = await writeContractAsync({
        address: contract.address,
        abi: ABI_BY_KEY[contract.key],
        functionName: def.setter,
        args: [arg],
        chainId,
      });
      setTxHash(hash);
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  const asAddress = isAddressLike(displayValue);

  return (
    <div className={`py-1.5 border-b border-line/50 last:border-0 ${asAddress ? "space-y-1" : "flex items-center justify-between gap-2"}`}>
      <span className="text-xs text-muted uppercase tracking-wide">{fieldKey}</span>
      {!editing ? (
        <div className={`flex items-center gap-2 min-w-0 ${asAddress ? "" : "shrink-0"}`}>
          {asAddress ? (
            <>
              <span className="font-mono text-xs text-cream truncate" title={displayValue}>{short(displayValue)}</span>
              <CopyIconButton value={displayValue} />
            </>
          ) : (
            <span className="font-mono text-sm text-cream">{displayValue}</span>
          )}
          {def && (
            <button onClick={() => setEditing(true)} className="text-[11px] text-ignite hover:underline shrink-0">
              Edit
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2 flex-wrap">
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-full sm:w-48 bg-black/30 border border-line rounded px-2 py-1 text-xs font-mono text-cream min-w-0"
          />
          <button
            onClick={submit}
            disabled={isPending || waiting}
            className="text-[11px] font-bold text-ignite hover:underline disabled:opacity-40 shrink-0"
          >
            {isPending || waiting ? "Confirm…" : "Save"}
          </button>
          <button onClick={() => setEditing(false)} className="text-[11px] text-muted hover:underline shrink-0">
            Cancel
          </button>
        </div>
      )}
      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </div>
  );
}

// FeeLocker's two bps distributions are set as pairs — dedicated editor.
function FeeLockerBpsEditor({
  contract,
  chainId,
  label,
  setter,
  fieldA,
  fieldB,
  onDone,
}: {
  contract: ContractSnapshot;
  chainId: number;
  label: string;
  setter: string;
  fieldA: string;
  fieldB: string;
  onDone: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [a, setA] = useState(() => contract.variables[fieldA]?.replace(/\s*bps$/, "") ?? "0");
  const [b, setB] = useState(() => contract.variables[fieldB]?.replace(/\s*bps$/, "") ?? "0");
  const [error, setError] = useState<string | null>(null);
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();
  const { isSuccess, isLoading: waiting } = useWaitForTransactionReceipt({ hash: txHash });

  if (isSuccess && txHash) {
    setTxHash(undefined);
    setEditing(false);
    onDone();
  }

  async function submit() {
    setError(null);
    try {
      const hash = await writeContractAsync({
        address: contract.address,
        abi: ABI_BY_KEY[contract.key],
        functionName: setter,
        args: [Number(a), Number(b)],
        chainId,
      });
      setTxHash(hash);
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  return (
    <div className="py-1.5 border-b border-line/50 last:border-0">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs text-muted uppercase tracking-wide">{label}</span>
        {!editing ? (
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm text-cream">
              {contract.variables[fieldA]} / {contract.variables[fieldB]}
            </span>
            <button onClick={() => setEditing(true)} className="text-[11px] text-ignite hover:underline">
              Edit
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input value={a} onChange={(e) => setA(e.target.value)} className="w-20 bg-black/30 border border-line rounded px-2 py-1 text-xs font-mono text-cream" />
            <span className="text-muted text-xs">/</span>
            <input value={b} onChange={(e) => setB(e.target.value)} className="w-20 bg-black/30 border border-line rounded px-2 py-1 text-xs font-mono text-cream" />
            <button onClick={submit} disabled={isPending || waiting} className="text-[11px] font-bold text-ignite hover:underline disabled:opacity-40">
              {isPending || waiting ? "Confirm…" : "Save"}
            </button>
            <button onClick={() => setEditing(false)} className="text-[11px] text-muted hover:underline">
              Cancel
            </button>
          </div>
        )}
      </div>
      {error && <p className="text-[11px] text-red-400 mt-1">{error}</p>}
    </div>
  );
}

function RenounceOwnershipPanel({ contract, chainId, chainName, onDone }: { contract: ContractSnapshot; chainId: number; chainName: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();
  const { isSuccess, isLoading: waiting } = useWaitForTransactionReceipt({ hash: txHash });

  if (isSuccess && txHash) {
    setTxHash(undefined);
    setOpen(false);
    setConfirmText("");
    onDone();
  }

  const requiredPhrase = `RENOUNCE ${contract.label}`;
  const canConfirm = confirmText.trim() === requiredPhrase;

  async function submit() {
    setError(null);
    try {
      const hash = await writeContractAsync({
        address: contract.address,
        abi: ABI_BY_KEY[contract.key],
        functionName: "renounceOwnership",
        args: [],
        chainId,
      });
      setTxHash(hash);
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  if (contract.ownable === "none") return null;

  return (
    <div className="mt-3 border-t border-red-500/30 pt-3">
      {!open ? (
        <button onClick={() => setOpen(true)} className="text-[11px] font-bold uppercase tracking-wide text-red-400 hover:underline">
          Danger zone: renounce ownership…
        </button>
      ) : (
        <div className="space-y-2 bg-red-500/5 border border-red-500/30 rounded-lg p-3">
          <p className="text-xs text-red-300 font-bold">
            ⚠ This permanently and irreversibly gives up owner control of {contract.label} on {chainName}.
          </p>
          <p className="text-[11px] text-red-300/80">
            After this, nobody — including you — will ever be able to change {contract.label}&rsquo;s fee recipient, fee %, or any
            other owner-only setting again. There is no undo, no recovery wallet, no admin override. Whatever the current values
            are (shown above) become permanent for the life of the contract. Only do this once you are certain the configuration is
            final and you want the contract to run fully autonomously forever.
          </p>
          <p className="text-[11px] text-muted">
            Type <span className="font-mono text-cream">{requiredPhrase}</span> to confirm:
          </p>
          <input
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            className="w-full bg-black/30 border border-red-500/40 rounded px-2 py-1.5 text-xs font-mono text-cream"
            placeholder={requiredPhrase}
          />
          <div className="flex gap-2">
            <Button variant="danger" size="sm" disabled={!canConfirm || isPending || waiting} onClick={submit}>
              {isPending || waiting ? "Confirm in wallet…" : "Permanently renounce ownership"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => { setOpen(false); setConfirmText(""); setError(null); }}>
              Cancel
            </Button>
          </div>
          {error && <p className="text-[11px] text-red-400">{error}</p>}
        </div>
      )}
    </div>
  );
}

function ContractCard({ chainSlug, chainId, chainName, contract, onRefresh }: { chainSlug: string; chainId: number; chainName: string; contract: ContractSnapshot; onRefresh: () => void }) {
  const explorerUrl = getChainConfig(chainSlug)?.explorerUrl;
  const isFeeLockerBps = contract.key === "feeLocker";

  return (
    <Panel className="hover:-translate-y-0">
      <div className="flex items-center justify-between mb-1 gap-2 flex-wrap">
        <h3 className="font-bold text-cream">{contract.label}</h3>
        <span className="text-[10px] uppercase tracking-wide text-muted border border-line rounded-full px-2 py-0.5 shrink-0">
          {contract.ownable === "two-step" ? "Ownable2Step" : contract.ownable === "single-step" ? "Ownable" : "Unowned"}
        </span>
      </div>
      <div className="flex items-center gap-1 mb-3 min-w-0">
        <a href={explorerUrl ? `${explorerUrl}/address/${contract.address}` : undefined} target="_blank" rel="noreferrer" className="text-[11px] font-mono text-muted hover:text-chrome truncate">
          {contract.address}
        </a>
        <CopyIconButton value={contract.address} />
      </div>

      {contract.ownable !== "none" && (
        <div className="text-xs mb-3 space-y-0.5">
          <div className="flex justify-between items-center gap-2">
            <span className="text-muted shrink-0">Owner</span>
            <span className="font-mono text-cream truncate" title={contract.owner ?? undefined}>{short(contract.owner)}</span>
          </div>
          {contract.pendingOwner && (
            <div className="flex justify-between items-center gap-2">
              <span className="text-muted shrink-0">Pending owner</span>
              <span className="font-mono text-amber-400 truncate" title={contract.pendingOwner}>{short(contract.pendingOwner)}</span>
            </div>
          )}
        </div>
      )}

      <div className="border-t border-line pt-2">
        {isFeeLockerBps ? (
          <>
            <VariableRow contract={contract} chainId={chainId} fieldKey="platformRecipient" displayValue={contract.variables.platformRecipient} onDone={onRefresh} />
            <FeeLockerBpsEditor
              contract={contract}
              chainId={chainId}
              label="wethPlatformBps / wethStakingBps"
              setter="setWethDistribution"
              fieldA="wethPlatformBps"
              fieldB="wethStakingBps"
              onDone={onRefresh}
            />
            <FeeLockerBpsEditor
              contract={contract}
              chainId={chainId}
              label="tokenBurnBps / tokenStakingBps"
              setter="setTokenDistribution"
              fieldA="tokenBurnBps"
              fieldB="tokenStakingBps"
              onDone={onRefresh}
            />
          </>
        ) : (
          Object.entries(contract.variables).map(([k, v]) => (
            <VariableRow key={k} contract={contract} chainId={chainId} fieldKey={k} displayValue={v} onDone={onRefresh} />
          ))
        )}
      </div>

      <RenounceOwnershipPanel contract={contract} chainId={chainId} chainName={chainName} onDone={onRefresh} />
    </Panel>
  );
}

function EvmWalletRow({ w }: { w: EvmWalletBalance }) {
  const usd = fmtUsd(w.usd);
  return (
    <div className="flex justify-between items-center text-xs py-0.5 gap-2">
      <span className="text-muted shrink-0">{w.name}</span>
      <span className="text-right">
        {w.explorerUrl ? (
          <a href={w.explorerUrl} target="_blank" rel="noreferrer" className="font-mono text-cream hover:text-chrome">
            {w.balance !== null ? `${Number(w.balance).toFixed(4)} ${w.symbol}` : "?"}
          </a>
        ) : (
          <span className="font-mono text-cream">{w.balance !== null ? `${Number(w.balance).toFixed(4)} ${w.symbol}` : "?"}</span>
        )}
        {usd && <span className="text-muted ml-1.5">({usd})</span>}
      </span>
    </div>
  );
}

function HoldingRow({ holding }: { holding: TokenHolding }) {
  const amount = Number(holding.balance);
  // Small balances would otherwise all render as "0.0000" and look identical.
  const shown = amount > 0 && amount < 0.0001 ? amount.toExponential(2) : amount.toFixed(4);
  return (
    <div className="flex justify-between items-center text-sm gap-2">
      <a
        href={holding.explorerUrl ?? undefined}
        target="_blank"
        rel="noreferrer"
        className="text-muted hover:text-chrome truncate"
        title={`${holding.name} · ${holding.address}`}
      >
        {holding.symbol}
      </a>
      <span className="text-right whitespace-nowrap">
        <span className="font-mono text-cream">{shown}</span>
        {holding.usd !== null && <span className="text-muted ml-1.5 text-xs">({fmtUsd(holding.usd)})</span>}
      </span>
    </div>
  );
}

function FeeWalletsPanel({ data, loading, onRefresh }: { data: FeeWalletsSnapshot | null; loading: boolean; onRefresh: () => void }) {
  const multisigUsd = data ? fmtUsd(data.robinhoodMultisig.usd) : null;
  // Native + WETH + every priced token, so the panel answers "how much is
  // sitting in the fee wallet" in one number.
  const multisigTotalUsd = data
    ? [data.robinhoodMultisig.usd, data.robinhoodMultisig.weth?.usd ?? null, ...data.robinhoodMultisig.tokens.map((t) => t.usd)]
        .filter((v): v is number => v !== null)
        .reduce((sum, v) => sum + v, 0)
    : null;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold uppercase tracking-wide text-muted">Fee wallets</h2>
        <button onClick={onRefresh} className="text-xs text-ignite hover:underline">{loading ? "Refreshing…" : "Refresh"}</button>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {data?.keeper?.map((k) => {
          const lvl = KEEPER_LEVEL_TEXT[k.level];
          return (
            <Panel key={k.address} className="hover:-translate-y-0 lg:col-span-2">
              <h3 className="font-bold text-cream mb-1">Keeper wallet (pays fee-sweep gas)</h3>
              <div className="flex items-center gap-1 mb-3">
                <a href={k.explorerUrl} target="_blank" rel="noreferrer" className="text-[11px] font-mono text-muted hover:text-chrome truncate">
                  {k.address}
                </a>
                <CopyIconButton value={k.address} />
              </div>
              <div className="flex justify-between items-center text-sm gap-2">
                <span className="text-muted">{k.chainName}</span>
                <span className="text-right">
                  <span className="font-mono text-cream">{k.balance !== null ? `${k.balance.toFixed(4)} ${k.symbol}` : "?"}</span>
                  <span className={`ml-2 text-xs font-bold ${lvl.cls}`}>{lvl.label}</span>
                </span>
              </div>
              <p className="text-[11px] text-muted mt-2">
                Sweeps fees into the multisig every 4 hours. Top it up with ETH when low; about 0.004 ETH lasts a month.
              </p>
              {k.error && <p className="text-[11px] text-down mt-1">{k.error}</p>}
            </Panel>
          );
        })}
        <Panel className="hover:-translate-y-0">
          <h3 className="font-bold text-cream mb-1">Robinhood fees multisig</h3>
          {data ? (
            <>
              <div className="flex items-center gap-1 mb-3">
                <a href={data.robinhoodMultisig.explorerUrl ?? undefined} target="_blank" rel="noreferrer" className="text-[11px] font-mono text-muted hover:text-chrome truncate">
                  {data.robinhoodMultisig.address}
                </a>
                <CopyIconButton value={data.robinhoodMultisig.address} />
              </div>
              <div className="flex justify-between items-center text-sm gap-2">
                <span className="text-muted">{data.robinhoodMultisig.chain}</span>
                <span className="text-right">
                  <span className="font-mono text-cream">
                    {data.robinhoodMultisig.balance !== null ? `${Number(data.robinhoodMultisig.balance).toFixed(4)} ${data.robinhoodMultisig.symbol}` : "?"}
                  </span>
                  {multisigUsd && <span className="text-muted ml-1.5 text-xs">({multisigUsd})</span>}
                </span>
              </div>

              {/* ERC-20 holdings — the platform's fee cut arrives as WETH, and
                  a launched token's own supply can land here too, so native
                  ETH alone was never the full picture of this wallet. */}
              <div className="mt-3 pt-3 border-t border-line space-y-1.5">
                {data.robinhoodMultisig.weth && <HoldingRow holding={data.robinhoodMultisig.weth} />}
                {data.robinhoodMultisig.tokens.map((t) => (
                  <HoldingRow key={t.address} holding={t} />
                ))}
                {data.robinhoodMultisig.tokens.length === 0 && (
                  <p className="text-[11px] text-muted">
                    No launched-token balances (checked the {data.robinhoodMultisig.tokensChecked} most recent launches).
                  </p>
                )}
                {multisigTotalUsd !== null && (
                  <div className="flex justify-between items-center text-xs pt-1.5 border-t border-line/60">
                    <span className="text-muted uppercase tracking-wide">Total</span>
                    <span className="font-mono text-cream">{fmtUsd(multisigTotalUsd)}</span>
                  </div>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-muted">Loading…</p>
          )}
        </Panel>

        <Panel className="hover:-translate-y-0">
          <h3 className="font-bold text-cream mb-1">Cross-chain fee wallet (LI.FI)</h3>
          {data ? (
            <div className="space-y-3">
              <div>
                <div className="flex items-center gap-1 mb-1">
                  <span className="text-[11px] font-mono text-muted truncate">{data.crossChain.evm.address}</span>
                  <CopyIconButton value={data.crossChain.evm.address} />
                  <span className="text-[10px] uppercase tracking-wide text-muted border border-line rounded-full px-1.5 shrink-0">EVM</span>
                </div>
                {data.crossChain.evm.chains.map((w) => (
                  <EvmWalletRow key={w.chainId} w={w} />
                ))}
              </div>
              <div className="border-t border-line pt-2 space-y-1.5">
                {(["solana", "sui", "tron"] as const).map((key) => {
                  const w = data.crossChain[key];
                  const usd = fmtUsd(w.usd);
                  return (
                    <div key={key}>
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] font-mono text-muted truncate">{w.address}</span>
                        <CopyIconButton value={w.address} />
                        <span className="text-[10px] uppercase tracking-wide text-muted border border-line rounded-full px-1.5 shrink-0">{key}</span>
                      </div>
                      <div className="flex justify-between items-center text-xs gap-2">
                        <span className="text-muted">Balance</span>
                        <span className="text-right">
                          <a href={w.explorerUrl} target="_blank" rel="noreferrer" className="font-mono text-cream hover:text-chrome">
                            {w.balance !== null ? `${w.balance.toFixed(4)} ${w.symbol}` : "?"}
                          </a>
                          {usd && <span className="text-muted ml-1.5">({usd})</span>}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">Loading…</p>
          )}
        </Panel>
      </div>
    </div>
  );
}

function ContractsFolder({ auth, onError }: { auth: { wallet: string; signature: string; timestamp: number }; onError: (msg: string) => void }) {
  const [chainsData, setChainsData] = useState<ChainSnapshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [feeWallets, setFeeWallets] = useState<FeeWalletsSnapshot | null>(null);
  const [feeWalletsLoading, setFeeWalletsLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);

  async function loadData() {
    setLoading(true);
    try {
      const res = await apiPost<{ chains: ChainSnapshot[] }>("/api/admin/contracts", auth);
      setChainsData(res.chains);
    } catch (err: any) {
      onError(err?.message ?? "Failed to load contract data");
    } finally {
      setLoading(false);
    }
  }

  async function loadFeeWallets() {
    setFeeWalletsLoading(true);
    try {
      const res = await apiPost<FeeWalletsSnapshot>("/api/admin/fee-wallets", auth);
      setFeeWallets(res);
    } catch (err: any) {
      onError(err?.message ?? "Failed to load fee wallet balances");
    } finally {
      setFeeWalletsLoading(false);
    }
  }

  if (!loaded) {
    setLoaded(true);
    loadData();
    loadFeeWallets();
  }

  return (
    <div className="space-y-6">
      <FeeWalletsPanel data={feeWallets} loading={feeWalletsLoading} onRefresh={loadFeeWallets} />

      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold uppercase tracking-wide text-muted">Contracts</h2>
        <button onClick={loadData} className="text-xs text-ignite hover:underline">
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {chainsData.map((chain) => (
        <div key={chain.slug} className="space-y-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-muted">{chain.name} <span className="font-mono text-[11px]">({chain.chainId})</span></h3>
          {/* Two columns max, not three — each card gets real width instead
              of a cramped third-of-the-page sliver, stacking into more rows
              instead. */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {chain.contracts.map((c) => (
              <ContractCard key={c.key} chainSlug={chain.slug} chainId={chain.chainId} chainName={chain.name} contract={c} onRefresh={loadData} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ================= Folder 3: KYC review (Phase 3.4 of the Music RWA plan) =================

interface AdminKycApplication {
  id: number;
  chainSlug: string | null;
  chainName: string | null;
  walletAddress: string;
  level: number;
  status: string;
  autoApproved: boolean;
  ocrConfidence: number | null;
  countryCode: number | null;
  rejectionReason: string | null;
  onchainRegistered: boolean;
  createdAt: string;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  email: string | null;
  documents: { id: number; document_type: string; mime_type: string; uploaded_at: string }[];
}

const LEVEL_LABELS: Record<number, string> = { 1: "Investor", 2: "Artist" };

function KYCFolder({ auth, onError }: { auth: { wallet: string; signature: string; timestamp: number }; onError: (msg: string) => void }) {
  const [applications, setApplications] = useState<AdminKycApplication[]>([]);
  const [statusFilter, setStatusFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<AdminKycApplication | null>(null);
  const [docUrls, setDocUrls] = useState<Record<number, string>>({});
  const [rejectReason, setRejectReason] = useState("");
  const [acting, setActing] = useState(false);
  const [chainFilter, setChainFilter] = useState("all");

  async function loadApplications() {
    setLoading(true);
    try {
      const res = await apiPost<{ applications: AdminKycApplication[] }>("/api/admin/kyc/applications", { ...auth, status: statusFilter, chainSlug: chainFilter });
      setApplications(res.applications);
      setLoaded(true);
    } catch (err: any) {
      onError(err?.message ?? "Failed to load KYC applications");
    } finally {
      setLoading(false);
    }
  }

  if (!loaded && !loading) loadApplications();

  async function viewDocument(documentId: number) {
    try {
      const res = await apiPost<{ url: string }>("/api/admin/kyc/document", { ...auth, documentId });
      setDocUrls((prev) => ({ ...prev, [documentId]: res.url }));
    } catch (err: any) {
      onError(err?.message ?? "Failed to load document");
    }
  }

  async function handleApprove(applicationId: number) {
    setActing(true);
    try {
      await apiPost("/api/admin/kyc/approve", { ...auth, applicationId });
      setSelected(null);
      loadApplications();
    } catch (err: any) {
      onError(err?.message ?? "Approve failed");
    } finally {
      setActing(false);
    }
  }

  async function handleReject(applicationId: number) {
    setActing(true);
    try {
      await apiPost("/api/admin/kyc/reject", { ...auth, applicationId, reason: rejectReason });
      setSelected(null);
      setRejectReason("");
      loadApplications();
    } catch (err: any) {
      onError(err?.message ?? "Reject failed");
    } finally {
      setActing(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex gap-1.5">
            {(["pending", "approved", "rejected", "all"] as const).map((s) => (
              <button
                key={s}
                onClick={() => { setStatusFilter(s); setLoaded(false); }}
                className={`text-xs px-2.5 py-1 rounded-full border ${statusFilter === s ? "border-silver text-chrome" : "border-line text-muted"}`}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <AdminChainSelect value={chainFilter} onChange={(slug) => { setChainFilter(slug); setSelected(null); setLoaded(false); }} />
            <button onClick={() => { setLoaded(false); }} className="text-xs text-ignite hover:underline">
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
        {applications.map((app) => (
          <Panel key={app.id} className={`cursor-pointer ${selected?.id === app.id ? "border-ignite" : ""}`}>
            <div onClick={() => setSelected(app)}>
              <div className="flex justify-between items-baseline">
                <span className="font-bold text-sm">{app.firstName} {app.lastName}</span>
                <span className="text-[10px] uppercase text-muted">{app.chainName ?? "?"} · {LEVEL_LABELS[app.level]}</span>
              </div>
              <div className="text-[11px] text-muted font-mono">{short(app.walletAddress)}</div>
              <div className="text-[11px] text-muted">
                {app.status} {app.autoApproved && "(auto)"} {app.ocrConfidence !== null && `· OCR ${app.ocrConfidence}%`}
              </div>
            </div>
          </Panel>
        ))}
        {applications.length === 0 && !loading && <p className="text-xs text-muted">No applications.</p>}
      </div>

      {selected && (
        <Panel className="space-y-3">
          <h3 className="font-bold text-sm">{selected.firstName} {selected.lastName}</h3>
          <div className="text-xs text-muted space-y-1">
            <div>Chain: {selected.chainName ?? "?"}</div>
            <div>Wallet: <span className="font-mono">{selected.walletAddress}</span></div>
            <div>DOB: {selected.dateOfBirth}</div>
            <div>Email: {selected.email}</div>
            <div>Country code: {selected.countryCode}</div>
            <div>Tier: {LEVEL_LABELS[selected.level]}</div>
            <div>OCR confidence: {selected.ocrConfidence ?? "—"}%</div>
          </div>

          <div className="border-t border-line pt-2 space-y-1">
            <p className="text-xs text-muted mb-1">Documents</p>
            {selected.documents.map((doc) => (
              <div key={doc.id} className="text-xs">
                {docUrls[doc.id] ? (
                  <a href={docUrls[doc.id]} target="_blank" rel="noreferrer" className="text-ignite hover:underline">
                    {doc.document_type} ↗
                  </a>
                ) : (
                  <button onClick={() => viewDocument(doc.id)} className="text-ignite hover:underline">
                    View {doc.document_type}
                  </button>
                )}
              </div>
            ))}
          </div>

          {selected.status === "pending" && (
            <div className="border-t border-line pt-2 space-y-2">
              <Button onClick={() => handleApprove(selected.id)} disabled={acting}>
                {acting ? "Working…" : "Approve"}
              </Button>
              <input
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Rejection reason"
                className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-xs"
              />
              <Button variant="danger" onClick={() => handleReject(selected.id)} disabled={acting}>
                Reject
              </Button>
            </div>
          )}
          {selected.status === "rejected" && selected.rejectionReason && (
            <p className="text-xs text-red-400">Rejected: {selected.rejectionReason}</p>
          )}
        </Panel>
      )}
    </div>
  );
}

// ================= Page shell =================

type Folder = "projects" | "contracts" | "kyc";

export default function AdminPage() {
  const { address, status } = useAccount();
  const isAdmin = useIsAdminWallet(address);
  const { signMessageAsync } = useSignMessage();

  const [auth, setAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState<Folder>("projects");
  // Guards against the effect below re-firing (e.g. a re-render while the
  // signature prompt is open) and spawning a second concurrent sign attempt
  // for the same wallet.
  const attemptedFor = useRef<string | null>(null);

  // Auto-authenticates a recognized admin wallet (checked client-side
  // against the server's ADMIN_WALLETS, a UX hint only) the moment it
  // connects — no "Unlock" button to notice and click. The real security
  // boundary is unchanged: every folder's own API call still re-runs
  // verifyAdmin() server-side against the private ADMIN_WALLETS var, so a
  // spoofed client-side check here can never grant real access, only skip
  // showing a button that would otherwise just fail server-side anyway.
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
      setError(null);
      try {
        const timestamp = Date.now();
        const message = buildAdminSignPayload(timestamp);
        const signature = await signMessageAsync({ message });
        setAuth({ wallet: address, signature, timestamp });
      } catch (err: any) {
        setError(err?.shortMessage ?? err?.message ?? "Failed to confirm access");
        attemptedFor.current = null; // let a retry (e.g. after a rejected signature) try again
      }
    })();
  }, [address, status, auth, signMessageAsync, isAdmin]);

  return (
    <PageChrome>
      <main className="max-w-6xl mx-auto px-4 pt-16 pb-16 space-y-6">
        <h1 className="font-display font-black uppercase text-2xl">Ops</h1>

        {/* Before the ops sign-in: a wallet a contract was offered to can accept it without ops access. */}
        <PendingOwnershipPanel />

        {!address ? (
          <Panel><ConnectWalletButton size="lg" /></Panel>
        ) : !auth ? (
          <Panel>
            <p className="text-sm text-muted mb-3">
              {isAdmin ? "Confirming access…" : "This wallet doesn't have ops access."}
            </p>
            {error && <p className="text-xs text-red-400">{error}</p>}
          </Panel>
        ) : (
          <>
            <div className="flex gap-2 border-b border-line">
              {(
                [
                  { key: "projects" as const, label: "📁 Projects" },
                  { key: "contracts" as const, label: "📁 Contracts & Fee Wallets" },
                  { key: "kyc" as const, label: "📁 KYC" },
                ]
              ).map((f) => (
                <button
                  key={f.key}
                  onClick={() => setFolder(f.key)}
                  className={`px-4 py-2 text-sm font-bold uppercase tracking-wide border-b-2 -mb-px transition-colors ${
                    folder === f.key ? "border-silver text-chrome" : "border-transparent text-muted hover:text-cream"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {folder === "projects" ? (
              <ProjectsFolder auth={auth} onError={setError} />
            ) : folder === "contracts" ? (
              <ContractsFolder auth={auth} onError={setError} />
            ) : (
              <KYCFolder auth={auth} onError={setError} />
            )}
          </>
        )}

        {error && <p className="text-sm text-red-400">{error}</p>}
      </main>
    </PageChrome>
  );
}
