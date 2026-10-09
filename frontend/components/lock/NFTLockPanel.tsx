"use client";

// components/lock/NFTLockPanel.tsx — locking Uniswap-V3-style LP position
// NFTs, the other half of lock.ignition-x.com. TokenLocker has supported
// this since V2 (lockNFT/unlockNFT/collectNFTFees) but there was no UI for
// it, so the page only ever offered ERC-20 locks.
//
// Reads locks straight off the contract rather than the indexer: no
// nft_locks table exists, and at this feature's scale (one shared contract,
// few locks) getNFTLockCount + a batched nftLocks() read is cheaper than a
// migration plus an indexing section. Same call it as I see it as the NFT
// rewards panel.
import { useEffect, useMemo, useState } from "react";
import { Clock, CheckCircle2, Image as ImageIcon } from "lucide-react";
import { formatUnits } from "viem";
import { useAccount, useReadContract, useReadContracts, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { tokenLockerAbi } from "@/config/abis";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

// Minimal ERC-721 surface — approve so the locker can pull the position in,
// and ownerOf to sanity-check the id before asking for a signature.
const erc721Abi = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "tokenId", type: "uint256" }], outputs: [] },
  { type: "function", name: "getApproved", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
] as const;

type NFTLockTuple = readonly [positionManager: `0x${string}`, tokenId: bigint, owner: `0x${string}`, unlockTime: bigint, withdrawn: boolean];

function localDatetime(hoursAhead: number): string {
  const d = new Date(Date.now() + hoursAhead * 3600_000);
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function NFTLockPanel({ chain, lockerAddress, lockFee }: { chain: ChainUiConfig; lockerAddress: `0x${string}`; lockFee: bigint }) {
  const { address: sender } = useAccount();

  // Defaults to this chain's canonical Uniswap V3 position manager, which is
  // what essentially every LP NFT here comes from — but stays editable, since
  // lockNFT accepts any ERC-721 position manager.
  const [pmAddress, setPmAddress] = useState<string>(chain.positionManagerAddress);
  const [tokenIdStr, setTokenIdStr] = useState("");
  const [unlockAt, setUnlockAt] = useState(() => localDatetime(24 * 30));
  const [error, setError] = useState<string | null>(null);

  const pmValid = /^0x[a-fA-F0-9]{40}$/.test(pmAddress.trim());
  const tokenId = useMemo(() => {
    try {
      return tokenIdStr.trim() === "" ? null : BigInt(tokenIdStr.trim());
    } catch {
      return null;
    }
  }, [tokenIdStr]);

  const unlockTs = useMemo(() => {
    const ms = new Date(unlockAt).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  }, [unlockAt]);
  const unlockInPast = unlockTs <= Math.floor(Date.now() / 1000);

  // Ownership + approval for the id being locked.
  const posQuery = useReadContracts({
    contracts:
      pmValid && tokenId !== null
        ? [
            { address: pmAddress.trim() as `0x${string}`, abi: erc721Abi, functionName: "ownerOf" as const, args: [tokenId], chainId: chain.chainId },
            { address: pmAddress.trim() as `0x${string}`, abi: erc721Abi, functionName: "getApproved" as const, args: [tokenId], chainId: chain.chainId },
          ]
        : [],
    query: { enabled: pmValid && tokenId !== null },
  });
  const posOwner = posQuery.data?.[0]?.result as `0x${string}` | undefined;
  const approvedTo = posQuery.data?.[1]?.result as `0x${string}` | undefined;
  const positionExists = posQuery.data?.[0]?.status === "success";
  const ownsPosition = Boolean(sender && posOwner && posOwner.toLowerCase() === sender.toLowerCase());
  const needsApproval = Boolean(approvedTo && approvedTo.toLowerCase() !== lockerAddress.toLowerCase());

  const { writeContractAsync, isPending, data: hash } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: chain.chainId, query: { enabled: Boolean(hash) } });

  // --- My LP locks, read on-chain ---
  const countQuery = useReadContract({
    address: lockerAddress, abi: tokenLockerAbi, functionName: "getNFTLockCount", chainId: chain.chainId,
  });
  const count = Number((countQuery.data as bigint | undefined) ?? 0n);
  const ids = useMemo(() => Array.from({ length: count }, (_, i) => i + 1), [count]); // ids are 1-indexed
  const locksQuery = useReadContracts({
    contracts: ids.map((id) => ({ address: lockerAddress, abi: tokenLockerAbi, functionName: "nftLocks" as const, args: [BigInt(id)], chainId: chain.chainId })),
    query: { enabled: count > 0 },
  });

  const myLocks = useMemo(() => {
    if (!locksQuery.data || !sender) return [];
    return locksQuery.data
      .map((r, i) => ({ id: ids[i], t: r.result as NFTLockTuple | undefined }))
      .filter((x) => x.t && x.t[2].toLowerCase() === sender.toLowerCase())
      .map((x) => ({ id: x.id, positionManager: x.t![0], tokenId: x.t![1], unlockTime: x.t![3], withdrawn: x.t![4] }));
  }, [locksQuery.data, ids, sender]);

  useEffect(() => {
    if (!receipt.isSuccess) return;
    setTokenIdStr("");
    posQuery.refetch();
    countQuery.refetch();
    locksQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  async function handleApprove() {
    if (!pmValid || tokenId === null) return;
    setError(null);
    try {
      await writeContractAsync({
        address: pmAddress.trim() as `0x${string}`, abi: erc721Abi, functionName: "approve",
        args: [lockerAddress, tokenId], chainId: chain.chainId,
      });
      await posQuery.refetch();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Approval failed");
    }
  }

  async function handleLock() {
    if (!pmValid || tokenId === null) return;
    setError(null);
    try {
      await writeContractAsync({
        address: lockerAddress, abi: tokenLockerAbi, functionName: "lockNFT",
        args: [pmAddress.trim() as `0x${string}`, tokenId, BigInt(unlockTs)],
        value: lockFee, chainId: chain.chainId,
      });
    } catch (err: any) {
      setError(err?.shortMessage ?? "Lock failed");
    }
  }

  return (
    <div className="space-y-4">
      <Panel className="space-y-3">
        <h3 className="font-display font-bold uppercase text-sm inline-flex items-center gap-1.5">
          <ImageIcon size={14} className="text-gold" /> Lock an LP position
        </h3>
        <p className="text-xs text-muted">
          Locks a Uniswap V3 liquidity position NFT for a chosen duration. The position keeps earning trading fees the
          whole time and you can take them out whenever you like — the position itself just can&rsquo;t move until its
          unlock date.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-muted block mb-1">Position ID</label>
            <input
              value={tokenIdStr}
              onChange={(e) => setTokenIdStr(e.target.value)}
              placeholder="e.g. 12345"
              inputMode="numeric"
              className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors font-mono"
            />
            {tokenId !== null && posQuery.isFetched && !positionExists && (
              <p className="text-xs text-red-400 mt-1">No position with that ID on this position manager.</p>
            )}
            {positionExists && !ownsPosition && (
              <p className="text-xs text-red-400 mt-1">That position belongs to another wallet.</p>
            )}
            {positionExists && ownsPosition && <p className="text-xs text-green-lite mt-1">You own this position.</p>}
          </div>
          <div>
            <label className="text-xs text-muted block mb-1">Unlock date</label>
            <input
              type="datetime-local"
              value={unlockAt}
              onChange={(e) => setUnlockAt(e.target.value)}
              className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors"
            />
            {unlockInPast && <p className="text-xs text-red-400 mt-1">Must be in the future.</p>}
          </div>
        </div>

        <details className="text-xs text-muted">
          <summary className="cursor-pointer hover:text-cream">Position manager (advanced)</summary>
          <input
            value={pmAddress}
            onChange={(e) => setPmAddress(e.target.value)}
            className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors mt-2 font-mono"
          />
          <p className="mt-1">
            Defaults to this chain&rsquo;s Uniswap V3 position manager. Only change it if your LP NFT came from a
            different contract.
          </p>
        </details>

        {needsApproval && ownsPosition ? (
          <Button variant="ghost" onClick={handleApprove} disabled={isPending || receipt.isLoading}>
            {isPending || receipt.isLoading ? "Approving…" : "Approve position"}
          </Button>
        ) : (
          <Button
            variant="gold"
            onClick={handleLock}
            disabled={!sender || !ownsPosition || unlockInPast || isPending || receipt.isLoading}
          >
            {isPending || receipt.isLoading ? "Locking…" : `Lock position (+${formatUnits(lockFee, 18)} ETH fee)`}
          </Button>
        )}
        {error && <p className="text-xs text-red-400">{error}</p>}
      </Panel>

      {myLocks.length > 0 && (
        <div>
          <h3 className="font-display font-bold uppercase text-sm mb-2">My locked positions</h3>
          <div className="space-y-3">
            {myLocks.map((l) => (
              <NFTLockRow key={l.id} chain={chain} lockerAddress={lockerAddress} lock={l} onChanged={() => locksQuery.refetch()} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function NFTLockRow({
  chain, lockerAddress, lock, onChanged,
}: {
  chain: ChainUiConfig;
  lockerAddress: `0x${string}`;
  lock: { id: number; positionManager: `0x${string}`; tokenId: bigint; unlockTime: bigint; withdrawn: boolean };
  onChanged: () => void;
}) {
  const { address: sender } = useAccount();
  const [error, setError] = useState<string | null>(null);
  const { writeContractAsync, isPending, data: hash } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: chain.chainId, query: { enabled: Boolean(hash) } });

  useEffect(() => {
    if (receipt.isSuccess) onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  const unlockDate = new Date(Number(lock.unlockTime) * 1000);
  const isUnlockable = !lock.withdrawn && Date.now() >= unlockDate.getTime();

  async function call(fn: "unlockNFT" | "collectNFTFees") {
    setError(null);
    try {
      await writeContractAsync({
        address: lockerAddress, abi: tokenLockerAbi, functionName: fn,
        args: fn === "collectNFTFees" ? [BigInt(lock.id), sender!] : [BigInt(lock.id)],
        chainId: chain.chainId,
      } as any);
    } catch (err: any) {
      setError(err?.shortMessage ?? "Transaction failed");
    }
  }

  return (
    <Panel className="space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-bold">
          LP position <span className="text-ignite font-mono text-sm">#{lock.tokenId.toString()}</span>
        </span>
        {lock.withdrawn ? (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-muted border border-line rounded-full px-2 py-0.5">
            <CheckCircle2 size={11} /> Returned
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-gold border border-gold/40 bg-gold/10 rounded-full px-2 py-0.5">
            <Clock size={11} /> {isUnlockable ? "Unlockable now" : `Unlocks ${unlockDate.toLocaleString()}`}
          </span>
        )}
      </div>

      {!lock.withdrawn && (
        <>
          <p className="text-xs text-muted">
            Trading fees can be collected any time, without unlocking — 10% of them goes to the platform, same as any
            other reward withdrawal here.
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => call("unlockNFT")} disabled={!isUnlockable || isPending || receipt.isLoading}>
              {isPending || receipt.isLoading ? "Working…" : "Unlock"}
            </Button>
            <Button variant="ghost" onClick={() => call("collectNFTFees")} disabled={!sender || isPending || receipt.isLoading}>
              {isPending || receipt.isLoading ? "Working…" : "Collect fees"}
            </Button>
          </div>
        </>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}
