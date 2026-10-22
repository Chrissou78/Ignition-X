// frontend/components/admin/RewardSettingsPanel.tsx — the owner-only settings
// on a launch's reward target.
//
// These all route through LaunchFactory rather than the target contract,
// because the factory IS the owner of every StakingPool and CreatorFeeVault it
// deploys. Calling the vault or pool directly from a wallet reverts, however
// much of an admin that wallet is.
//
// That ownership is also why the factory needs a passthrough for every
// onlyOwner function on them: one it lacks is one nobody can ever call. Two
// were missing before this panel existed — the vault's platform recipient,
// which would have frozen the claim-fee destination for the life of each
// vault, and the staking pool's rescue hatch, which would have stranded any
// token mistakenly sent to a pool. Both cost a factory redeploy to add.
"use client";

import { useState } from "react";
import { useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { isAddress, parseUnits, zeroAddress } from "viem";
import { launchFactoryAbi, creatorFeeVaultAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";

type Field =
  | { kind: "bps"; label: string; hint: string; fn: "setCreatorFeeVaultClaimFee" }
  | { kind: "address"; label: string; hint: string; fn: "setCreatorFeeVaultPlatformRecipient" | "setStakingPoolTreasury" };

function Row({
  chain,
  tokenAddress,
  field,
  current,
  onDone,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
  field: Field;
  current?: string;
  onDone: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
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
      // Validated here rather than left to the revert: an address typo costs a
      // failed transaction and a confusing error, and for the recipient fields
      // a WRONG but valid address silently redirects real money.
      let arg: unknown;
      if (field.kind === "bps") {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 0 || n > 1000) throw new Error("0–1000 bps (max 10%)");
        arg = n;
      } else {
        if (!isAddress(value)) throw new Error("not a valid address");
        if (value === zeroAddress) throw new Error("refusing the zero address");
        arg = value;
      }
      setTxHash(
        await writeContractAsync({
          address: chain.factoryAddress,
          abi: launchFactoryAbi,
          functionName: field.fn,
          args: [tokenAddress, arg] as never,
          chainId: chain.chainId,
        })
      );
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  return (
    <div className="py-1.5 border-b border-line/50 last:border-0">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <span className="text-xs text-muted uppercase tracking-wide">{field.label}</span>
          <div className="text-[10px] text-muted">{field.hint}</div>
        </div>
        {!editing ? (
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-cream break-all">{current ?? "—"}</span>
            <button onClick={() => { setValue(current ?? ""); setEditing(true); }} className="text-[11px] text-ignite hover:underline">
              Edit
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={field.kind === "bps" ? "500" : "0x…"}
              className={`${field.kind === "bps" ? "w-20" : "w-[26rem] max-w-full"} bg-black/30 border border-line rounded px-2 py-1 text-xs font-mono text-cream`}
            />
            <button onClick={submit} disabled={isPending || waiting} className="text-[11px] font-bold text-ignite hover:underline disabled:opacity-40">
              {isPending || waiting ? "Confirm…" : "Save"}
            </button>
            <button onClick={() => { setEditing(false); setError(null); }} className="text-[11px] text-muted hover:underline">
              Cancel
            </button>
          </div>
        )}
      </div>
      {error && <p className="text-[11px] text-red-400 mt-1">{error}</p>}
    </div>
  );
}

export function RewardSettingsPanel({
  chain,
  tokenAddress,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
}) {
  const { data: vault, refetch: refetchVault } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "creatorFeeVaultOf",
    args: [tokenAddress],
    chainId: chain.chainId,
  });
  const vaultAddr = vault && vault !== zeroAddress ? (vault as `0x${string}`) : undefined;

  const { data: claimFeeBps, refetch: refetchFee } = useReadContract({
    address: vaultAddr,
    abi: creatorFeeVaultAbi,
    functionName: "claimFeeBps",
    chainId: chain.chainId,
    query: { enabled: Boolean(vaultAddr) },
  });
  const { data: recipient, refetch: refetchRecipient } = useReadContract({
    address: vaultAddr,
    abi: creatorFeeVaultAbi,
    functionName: "platformRecipient",
    chainId: chain.chainId,
    query: { enabled: Boolean(vaultAddr) },
  });

  const refresh = () => {
    refetchVault();
    refetchFee();
    refetchRecipient();
  };

  // Only shown for creator-fee launches. A staking launch has no vault, and
  // rendering empty rows for settings that do not exist invites someone to try
  // to set them.
  if (!vaultAddr) return null;

  return (
    <div className="border border-line rounded-lg p-3 space-y-1">
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs text-muted uppercase tracking-wide font-bold">Creator vault settings</span>
        <button onClick={refresh} className="text-[11px] text-muted hover:underline">Refresh</button>
      </div>
      <div className="text-[10px] text-muted font-mono break-all mb-1">{vaultAddr}</div>

      <Row
        chain={chain}
        tokenAddress={tokenAddress}
        field={{
          kind: "bps",
          label: "Claim fee",
          hint: "Basis points taken from each claim, both sides. Capped at 1000 (10%) by the contract.",
          fn: "setCreatorFeeVaultClaimFee",
        }}
        current={claimFeeBps !== undefined ? `${claimFeeBps} bps (${Number(claimFeeBps) / 100}%)` : undefined}
        onDone={refresh}
      />
      <Row
        chain={chain}
        tokenAddress={tokenAddress}
        field={{
          kind: "address",
          label: "Fee recipient",
          hint: "Where this vault's claim fee is sent. Baked in at launch, so it needs setting here after any platform wallet rotation.",
          fn: "setCreatorFeeVaultPlatformRecipient",
        }}
        current={recipient as string | undefined}
        onDone={refresh}
      />
    </div>
  );
}
