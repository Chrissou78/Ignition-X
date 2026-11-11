"use client";
// The platform contracts whose ownership has been offered to the connected wallet (Ownable2Step: the current owner
// called transferOwnership, the new one must accept), with a button to accept each. Shown on /admin to any wallet that
// is a pending owner, without the ops sign-in: the owner reads are public and only the pending owner can accept, so
// the wallet that receives a new chain's contracts (Elysium's interim owner) does not need ops access first.
import { useState } from "react";
import { useAccount, useReadContracts, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { liveChains } from "@/lib/chainRegistry";
import { getChainConfig } from "@/config/chains";
import { v2Deployments } from "@/config/v2.generated";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

const OWNABLE2STEP_ABI = [
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "pendingOwner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "acceptOwnership", stateMutability: "nonpayable", inputs: [], outputs: [] },
] as const;

type Target = { chainId: number; chainName: string; label: string; address: Address };

/** Every two-step-owned platform contract on the live chains: the V2 hook, escrow and factory, and TokenLockerV2. */
function targets(): Target[] {
  const out: Target[] = [];
  for (const c of liveChains()) {
    if (c.isTestnet) continue;
    const ui = getChainConfig(c.slug);
    const d = (v2Deployments as Record<number, { hook: string; escrow: string; factory: string }>)[c.chainId];
    if (d) {
      out.push({ chainId: c.chainId, chainName: c.name, label: "IgnitionXHook", address: d.hook as Address });
      out.push({ chainId: c.chainId, chainName: c.name, label: "FeeEscrowV2", address: d.escrow as Address });
      out.push({ chainId: c.chainId, chainName: c.name, label: "LaunchFactoryV2", address: d.factory as Address });
    }
    if (ui?.tokenLockerV2Address) out.push({ chainId: c.chainId, chainName: c.name, label: "TokenLockerV2", address: ui.tokenLockerV2Address });
  }
  return out;
}

const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function AcceptRow({ t, onDone }: { t: Target; onDone: () => void }) {
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [hash, setHash] = useState<`0x${string}` | undefined>();
  const [error, setError] = useState<string | null>(null);
  const { isLoading: waiting, isSuccess } = useWaitForTransactionReceipt({ hash, chainId: t.chainId });
  if (isSuccess && hash) {
    setHash(undefined);
    onDone();
  }
  async function accept() {
    setError(null);
    try {
      setHash(await writeContractAsync({ address: t.address, abi: OWNABLE2STEP_ABI, functionName: "acceptOwnership", chainId: t.chainId }));
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-b border-line/50 last:border-0">
      <div className="min-w-0">
        <div className="text-sm font-bold">{t.label} <span className="text-muted font-normal">on {t.chainName}</span></div>
        <div className="font-mono text-xs text-muted truncate">{t.address}</div>
        {error && <div className="text-xs text-red-400 mt-1">{error}</div>}
      </div>
      <Button size="sm" variant="ignite" onClick={accept} disabled={isPending || waiting}>
        {isPending ? "Confirm in wallet…" : waiting ? "Accepting…" : "Accept ownership"}
      </Button>
    </div>
  );
}

export function PendingOwnershipPanel() {
  const { address } = useAccount();
  const list = targets();
  const { data, refetch } = useReadContracts({
    contracts: list.flatMap((t) => [
      { address: t.address, abi: OWNABLE2STEP_ABI, functionName: "owner" as const, chainId: t.chainId },
      { address: t.address, abi: OWNABLE2STEP_ABI, functionName: "pendingOwner" as const, chainId: t.chainId },
    ]),
    query: { enabled: !!address && list.length > 0 },
  });
  if (!address || !data) return null;
  const pending = list.filter((_, i) => same(data[2 * i + 1]?.result as string | undefined, address));
  if (pending.length === 0) return null;
  return (
    <Panel>
      <h2 className="font-display font-black uppercase text-lg mb-1">Ownership offered to this wallet</h2>
      <p className="text-xs text-muted mb-3">
        Each contract below was offered to {address.slice(0, 6)}…{address.slice(-4)}. Accepting makes this wallet the owner; one
        transaction each, on that contract&apos;s chain.
      </p>
      {pending.map((t) => (
        <AcceptRow key={`${t.chainId}-${t.address}`} t={t} onDone={() => refetch()} />
      ))}
    </Panel>
  );
}
