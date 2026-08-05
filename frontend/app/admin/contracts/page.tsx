"use client";

// Admin monitoring dashboard for every owner-controlled platform contract
// across both chains — LaunchFactory, FeeLocker, DisperseFee,
// LiquidityFeeRouter, PlatformFeeRouterV2. Reads come from
// /api/admin/contracts (server-side, verifyAdmin-gated, plain on-chain
// reads — nothing secret). Writes (setters, ownership transfer,
// renounceOwnership) are sent directly from the connected admin wallet via
// wagmi, never relayed through the server — the contracts' own onlyOwner
// checks are the real enforcement; the sign-in gate here just keeps the
// edit UI itself from being reachable by anyone who doesn't control an
// ADMIN_WALLETS wallet.
import { useState } from "react";
import { useAccount, useSignMessage, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { parseEther } from "viem";
import { getChainConfig } from "@/config/chains";
import { disperseAbi, feeLockerAbi, launchFactoryAbi, liquidityFeeRouterAbi, platformFeeRouterV2Abi } from "@/config/abis";
import { PageChrome } from "@/components/ui/PageChrome";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { CopyIconButton } from "@/components/CopyableAddress";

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
  explorerUrl: string | null;
}
interface FeeWalletsSnapshot {
  robinhoodMultisig: { address: string; chain: string; balance: string | null; symbol: string; explorerUrl: string | null };
  crossChain: {
    evm: { address: string; chains: EvmWalletBalance[] };
    solana: { address: string; balance: number | null; symbol: string; explorerUrl: string };
    sui: { address: string; balance: number | null; symbol: string; explorerUrl: string };
    tron: { address: string; balance: number | null; symbol: string; explorerUrl: string };
  };
}

const ABI_BY_KEY: Record<string, any> = {
  launchFactory: launchFactoryAbi,
  feeLocker: feeLockerAbi,
  disperseFee: disperseAbi,
  liquidityFeeRouter: liquidityFeeRouterAbi,
  platformFeeRouterV2: platformFeeRouterV2Abi,
};

// Field editors — how to turn a raw text input back into the setter's
// argument. Fields not listed here render as read-only.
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
  // feeLocker's bps pairs are combined setters (setWethDistribution,
  // setTokenDistribution) — handled by a dedicated editor, not this map.
  feeLocker: {
    platformRecipient: { setter: "setPlatformRecipient", kind: "address" },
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

// One editable variable row — read-only display unless a setter mapping
// exists for that field on that contract.
function VariableRow({
  chainSlug,
  contract,
  fieldKey,
  displayValue,
  onDone,
}: {
  chainSlug: string;
  contract: ContractSnapshot;
  fieldKey: string;
  displayValue: string;
  onDone: () => void;
}) {
  const def = FIELD_SETTERS[contract.key]?.[fieldKey];
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(() => displayValueToInputDefault(displayValue, def?.kind ?? "raw"));
  const [error, setError] = useState<string | null>(null);
  const { writeContractAsync, isPending } = useWriteContract();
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
      });
      setTxHash(hash);
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  return (
    <div className="flex items-center justify-between gap-2 py-1.5 border-b border-line/50 last:border-0">
      <span className="text-xs text-muted uppercase tracking-wide">{fieldKey}</span>
      {!editing ? (
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm text-cream">{displayValue}</span>
          {def && (
            <button onClick={() => setEditing(true)} className="text-[11px] text-green hover:underline">
              Edit
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-40 bg-black/30 border border-line rounded px-2 py-1 text-xs font-mono text-cream"
          />
          <button
            onClick={submit}
            disabled={isPending || waiting}
            className="text-[11px] font-bold text-green hover:underline disabled:opacity-40"
          >
            {isPending || waiting ? "Confirm…" : "Save"}
          </button>
          <button onClick={() => setEditing(false)} className="text-[11px] text-muted hover:underline">
            Cancel
          </button>
        </div>
      )}
      {error && <p className="text-[11px] text-red-400 basis-full">{error}</p>}
    </div>
  );
}

// FeeLocker's two bps distributions are set as pairs — dedicated editor.
function FeeLockerBpsEditor({
  contract,
  label,
  setter,
  fieldA,
  fieldB,
  onDone,
}: {
  contract: ContractSnapshot;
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
  const { writeContractAsync, isPending } = useWriteContract();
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
      });
      setTxHash(hash);
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  return (
    <div className="py-1.5 border-b border-line/50 last:border-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted uppercase tracking-wide">{label}</span>
        {!editing ? (
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm text-cream">
              {contract.variables[fieldA]} / {contract.variables[fieldB]}
            </span>
            <button onClick={() => setEditing(true)} className="text-[11px] text-green hover:underline">
              Edit
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input value={a} onChange={(e) => setA(e.target.value)} className="w-20 bg-black/30 border border-line rounded px-2 py-1 text-xs font-mono text-cream" />
            <span className="text-muted text-xs">/</span>
            <input value={b} onChange={(e) => setB(e.target.value)} className="w-20 bg-black/30 border border-line rounded px-2 py-1 text-xs font-mono text-cream" />
            <button onClick={submit} disabled={isPending || waiting} className="text-[11px] font-bold text-green hover:underline disabled:opacity-40">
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

function RenounceOwnershipPanel({ contract, chainName, onDone }: { contract: ContractSnapshot; chainName: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { writeContractAsync, isPending } = useWriteContract();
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

function ContractCard({ chainSlug, chainName, contract, onRefresh }: { chainSlug: string; chainName: string; contract: ContractSnapshot; onRefresh: () => void }) {
  const explorerUrl = getChainConfig(chainSlug)?.explorerUrl;
  const isFeeLockerBps = contract.key === "feeLocker";

  return (
    <Panel className="hover:-translate-y-0">
      <div className="flex items-center justify-between mb-1">
        <h3 className="font-bold text-cream">{contract.label}</h3>
        <span className="text-[10px] uppercase tracking-wide text-muted border border-line rounded-full px-2 py-0.5">
          {contract.ownable === "two-step" ? "Ownable2Step" : contract.ownable === "single-step" ? "Ownable" : "Unowned"}
        </span>
      </div>
      <div className="flex items-center gap-1 mb-3">
        <a href={explorerUrl ? `${explorerUrl}/address/${contract.address}` : undefined} target="_blank" rel="noreferrer" className="text-[11px] font-mono text-muted hover:text-green truncate">
          {contract.address}
        </a>
        <CopyIconButton value={contract.address} />
      </div>

      {contract.ownable !== "none" && (
        <div className="text-xs mb-3 space-y-0.5">
          <div className="flex justify-between">
            <span className="text-muted">Owner</span>
            <span className="font-mono text-cream">{short(contract.owner)}</span>
          </div>
          {contract.pendingOwner && (
            <div className="flex justify-between">
              <span className="text-muted">Pending owner</span>
              <span className="font-mono text-amber-400">{short(contract.pendingOwner)}</span>
            </div>
          )}
        </div>
      )}

      <div className="border-t border-line pt-2">
        {isFeeLockerBps ? (
          <>
            <VariableRow chainSlug={chainSlug} contract={contract} fieldKey="platformRecipient" displayValue={contract.variables.platformRecipient} onDone={onRefresh} />
            <FeeLockerBpsEditor
              contract={contract}
              label="wethPlatformBps / wethStakingBps"
              setter="setWethDistribution"
              fieldA="wethPlatformBps"
              fieldB="wethStakingBps"
              onDone={onRefresh}
            />
            <FeeLockerBpsEditor
              contract={contract}
              label="tokenBurnBps / tokenStakingBps"
              setter="setTokenDistribution"
              fieldA="tokenBurnBps"
              fieldB="tokenStakingBps"
              onDone={onRefresh}
            />
          </>
        ) : (
          Object.entries(contract.variables).map(([k, v]) => (
            <VariableRow key={k} chainSlug={chainSlug} contract={contract} fieldKey={k} displayValue={v} onDone={onRefresh} />
          ))
        )}
      </div>

      <RenounceOwnershipPanel contract={contract} chainName={chainName} onDone={onRefresh} />
    </Panel>
  );
}

function EvmWalletRow({ w }: { w: EvmWalletBalance }) {
  return (
    <div className="flex justify-between text-xs py-0.5">
      <span className="text-muted">{w.name}</span>
      {w.explorerUrl ? (
        <a href={w.explorerUrl} target="_blank" rel="noreferrer" className="font-mono text-cream hover:text-green">
          {w.balance !== null ? `${Number(w.balance).toFixed(4)} ${w.symbol}` : "?"}
        </a>
      ) : (
        <span className="font-mono text-cream">{w.balance !== null ? `${Number(w.balance).toFixed(4)} ${w.symbol}` : "?"}</span>
      )}
    </div>
  );
}

function FeeWalletsPanel({ data, loading, onRefresh }: { data: FeeWalletsSnapshot | null; loading: boolean; onRefresh: () => void }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold uppercase tracking-wide text-muted">Fee wallets</h2>
        <button onClick={onRefresh} className="text-xs text-green hover:underline">{loading ? "Refreshing…" : "Refresh"}</button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Panel className="hover:-translate-y-0">
          <h3 className="font-bold text-cream mb-1">Robinhood fees multisig</h3>
          {data ? (
            <>
              <div className="flex items-center gap-1 mb-3">
                <a href={data.robinhoodMultisig.explorerUrl ?? undefined} target="_blank" rel="noreferrer" className="text-[11px] font-mono text-muted hover:text-green truncate">
                  {data.robinhoodMultisig.address}
                </a>
                <CopyIconButton value={data.robinhoodMultisig.address} />
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted">{data.robinhoodMultisig.chain}</span>
                <span className="font-mono text-cream">
                  {data.robinhoodMultisig.balance !== null ? `${Number(data.robinhoodMultisig.balance).toFixed(4)} ${data.robinhoodMultisig.symbol}` : "?"}
                </span>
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
                  <span className="text-[10px] uppercase tracking-wide text-muted border border-line rounded-full px-1.5">EVM</span>
                </div>
                {data.crossChain.evm.chains.map((w) => (
                  <EvmWalletRow key={w.chainId} w={w} />
                ))}
              </div>
              <div className="border-t border-line pt-2 space-y-1.5">
                {(["solana", "sui", "tron"] as const).map((key) => {
                  const w = data.crossChain[key];
                  return (
                    <div key={key}>
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] font-mono text-muted truncate">{w.address}</span>
                        <CopyIconButton value={w.address} />
                        <span className="text-[10px] uppercase tracking-wide text-muted border border-line rounded-full px-1.5">{key}</span>
                      </div>
                      <div className="flex justify-between text-xs">
                        <span className="text-muted">Balance</span>
                        <a href={w.explorerUrl} target="_blank" rel="noreferrer" className="font-mono text-cream hover:text-green">
                          {w.balance !== null ? `${w.balance.toFixed(4)} ${w.symbol}` : "?"}
                        </a>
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

export default function AdminContractsPage() {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();

  const [auth, setAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chainsData, setChainsData] = useState<ChainSnapshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [feeWallets, setFeeWallets] = useState<FeeWalletsSnapshot | null>(null);
  const [feeWalletsLoading, setFeeWalletsLoading] = useState(false);

  async function loadData(a: { wallet: string; signature: string; timestamp: number }) {
    setLoading(true);
    setError(null);
    try {
      const res = await apiPost<{ chains: ChainSnapshot[] }>("/api/admin/contracts", a);
      setChainsData(res.chains);
    } catch (err: any) {
      setError(err?.message ?? "Failed to load contract data");
    } finally {
      setLoading(false);
    }
  }

  async function loadFeeWallets(a: { wallet: string; signature: string; timestamp: number }) {
    setFeeWalletsLoading(true);
    try {
      const res = await apiPost<FeeWalletsSnapshot>("/api/admin/fee-wallets", a);
      setFeeWallets(res);
    } catch (err: any) {
      setError(err?.message ?? "Failed to load fee wallet balances");
    } finally {
      setFeeWalletsLoading(false);
    }
  }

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
      await Promise.all([loadData(nextAuth), loadFeeWallets(nextAuth)]);
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Failed to unlock");
    } finally {
      setUnlocking(false);
    }
  }

  return (
    <PageChrome>
      <main className="max-w-6xl mx-auto px-4 pt-16 pb-16 space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="font-display font-black uppercase text-2xl">Ops: contracts &amp; fees</h1>
            <p className="text-sm text-muted">
              Live owner/config state for every platform contract. Edits are signed and broadcast from your own wallet — the
              contracts&rsquo; onlyOwner checks are what actually enforce access, this page just keeps the UI itself admin-only.
            </p>
          </div>
          <a href="/admin" className="text-xs font-bold uppercase tracking-wide text-green hover:underline shrink-0">
            ← Project fee diagnostics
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
          <>
            <FeeWalletsPanel data={feeWallets} loading={feeWalletsLoading} onRefresh={() => loadFeeWallets(auth)} />

            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold uppercase tracking-wide text-muted">Contracts</h2>
              <button onClick={() => loadData(auth)} className="text-xs text-green hover:underline">
                {loading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
            {chainsData.map((chain) => (
              <div key={chain.slug} className="space-y-3">
                <h2 className="text-sm font-bold uppercase tracking-wide text-muted">{chain.name} <span className="font-mono text-[11px]">({chain.chainId})</span></h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {chain.contracts.map((c) => (
                    <ContractCard key={c.key} chainSlug={chain.slug} chainName={chain.name} contract={c} onRefresh={() => loadData(auth)} />
                  ))}
                </div>
              </div>
            ))}
          </>
        )}

        {error && <p className="text-sm text-red-400">{error}</p>}
      </main>
    </PageChrome>
  );
}
