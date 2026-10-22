"use client";

// components/nft/MetadataControls.tsx — creator-only panel for a
// collection's metadata directory. Renders nothing at all unless the
// connected wallet IS the collection's deployer, so it's invisible to
// holders and to the platform admin alike (the contract enforces the same
// thing on-chain via NotDeployer — this is presentation, not the guard).
//
// Two operations, both from contracts/LaunchNFT.sol:
//   setBaseURI      — delayed reveal, or recovery from a wrong/dead CID
//   freezeMetadata  — one-way lock, the creator's promise the art is final
import { useEffect, useState } from "react";
import { Lock, ImageIcon } from "lucide-react";
import { useAccount, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { ChainUiConfig } from "@/config/chains";
import { launchNFTAbi } from "@/config/abis";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

export function MetadataControls({
  chain, collectionAddress, deployer, currentBaseUri, onChanged,
}: {
  chain: ChainUiConfig;
  collectionAddress: `0x${string}`;
  deployer: string;
  currentBaseUri: string | null;
  onChanged: () => void;
}) {
  const { address: sender } = useAccount();
  const isCreator = Boolean(sender && sender.toLowerCase() === deployer.toLowerCase());

  const frozenQuery = useReadContract({
    address: collectionAddress,
    abi: launchNFTAbi,
    functionName: "metadataFrozen",
    chainId: chain.chainId,
  });
  const frozen = Boolean(frozenQuery.data);

  const [newBaseUri, setNewBaseUri] = useState("");
  const [confirmFreeze, setConfirmFreeze] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { writeContractAsync, isPending, data: hash } = useWriteContractOnChain();
  const receipt = useWaitForTransactionReceipt({ hash, query: { enabled: Boolean(hash) } });

  useEffect(() => {
    if (!receipt.isSuccess) return;
    setNewBaseUri("");
    setConfirmFreeze(false);
    frozenQuery.refetch();
    onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  // Invisible to everyone but the creator.
  if (!isCreator) return null;

  async function handleSetBaseUri() {
    setError(null);
    try {
      await writeContractAsync({
        address: collectionAddress,
        abi: launchNFTAbi,
        functionName: "setBaseURI",
        args: [newBaseUri.trim()],
        chainId: chain.chainId,
      });
    } catch (err: any) {
      setError(err?.shortMessage ?? "Update failed");
    }
  }

  async function handleFreeze() {
    setError(null);
    try {
      await writeContractAsync({
        address: collectionAddress,
        abi: launchNFTAbi,
        functionName: "freezeMetadata",
        chainId: chain.chainId,
      });
    } catch (err: any) {
      setError(err?.shortMessage ?? "Freeze failed");
    }
  }

  return (
    <Panel className="space-y-3">
      <h3 className="font-display font-bold uppercase text-sm inline-flex items-center gap-1.5">
        <ImageIcon size={14} className="text-gold" /> Metadata (creator only)
      </h3>

      <div className="text-xs text-muted">
        Current directory:{" "}
        <span className="font-mono text-cream break-all">{currentBaseUri || "— not set —"}</span>
      </div>

      {frozen ? (
        <p className="text-xs text-green-lite inline-flex items-center gap-1.5">
          <Lock size={12} /> Frozen — this collection&rsquo;s metadata can never be changed again.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted">
            Repoint the metadata directory — used for a delayed reveal, or to fix a wrong or unpinned CID. Every
            token&rsquo;s image is re-read afterward. Ends with a trailing slash, e.g.{" "}
            <span className="font-mono">ipfs://&lt;cid&gt;/</span>
          </p>
          <input
            value={newBaseUri}
            onChange={(e) => setNewBaseUri(e.target.value)}
            placeholder="ipfs://<cid>/"
            className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
          />
          <Button
            variant="ghost"
            onClick={handleSetBaseUri}
            disabled={!newBaseUri.trim() || isPending || receipt.isLoading}
          >
            {isPending || receipt.isLoading ? "Updating…" : "Update metadata directory"}
          </Button>

          <div className="border-t border-line pt-3 space-y-2">
            <p className="text-xs text-muted">
              Freezing permanently disables the update above — it&rsquo;s how you prove to holders the art can never
              be swapped out. <span className="text-amber-400">This cannot be undone.</span>
            </p>
            {confirmFreeze ? (
              <div className="flex gap-2">
                <Button variant="ghost" onClick={handleFreeze} disabled={isPending || receipt.isLoading}>
                  {isPending || receipt.isLoading ? "Freezing…" : "Yes, freeze forever"}
                </Button>
                <button type="button" onClick={() => setConfirmFreeze(false)} className="text-xs text-muted hover:text-cream">
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmFreeze(true)}
                className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-2 text-muted hover:border-amber-400 hover:text-amber-400 transition-colors"
              >
                Freeze metadata…
              </button>
            )}
          </div>
        </>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}
