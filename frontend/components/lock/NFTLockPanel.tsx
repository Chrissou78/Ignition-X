"use client";

// components/lock/NFTLockPanel.tsx — locking Uniswap-V3-style LP position
// NFTs, the other half of lock.ignition-x.com. TokenLocker has supported
// this since V2 (lockNFT/unlockNFT/collectNFTFees) but there was no UI for
// it, so the page only ever offered ERC-20 locks.
//
// Two lockers are handled. When chain.tokenLockerV2Address is set, new positions are locked through
// TokenLockerV2.lockPosition (Uniswap V3 or V4 positions); locks already held by the original TokenLocker
// (lockNFT) are still listed and managed there. With V2 unset only the original locker is used.
//
// Reads locks straight off the contract rather than the indexer: no
// nft_locks table exists, and at this feature's scale (one shared contract,
// few locks) getNFTLockCount + a batched nftLocks() read is cheaper than a
// migration plus an indexing section. Same call it as I see it as the NFT
// rewards panel.
import { useMemo, useState } from "react";
import { Clock, CheckCircle2, Image as ImageIcon } from "lucide-react";
import { formatUnits } from "viem";
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { ChainUiConfig } from "@/config/chains";
import { tokenLockerAbi } from "@/config/abis";
import { v2Abis } from "@/config/v2.generated";
import { lockerTxProblem, RECEIPT_TIMEOUT_MS } from "@/lib/lockerErrors";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

// Minimal ERC-721 surface — approve so the locker can pull the position in,
// and ownerOf to sanity-check the id before asking for a signature.
const erc721Abi = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "tokenId", type: "uint256" }], outputs: [] },
  { type: "function", name: "getApproved", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
] as const;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

type NFTLockTuple = readonly [positionManager: `0x${string}`, tokenId: bigint, owner: `0x${string}`, unlockTime: bigint, withdrawn: boolean];

function localDatetime(hoursAhead: number): string {
  const d = new Date(Date.now() + hoursAhead * 3600_000);
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function NFTLockPanel({ chain, lockerAddress, lockFee }: { chain: ChainUiConfig; lockerAddress: `0x${string}`; lockFee: bigint }) {
  const { address: sender } = useAccount();
  const publicClient = usePublicClient({ chainId: chain.chainId });

  const lockerV1 = chain.tokenLockerAddress;
  const lockerV2 = chain.tokenLockerV2Address;
  // The V4 option is offered only where the chain has a V4 position manager.
  const v4Manager = chain.v4PositionManager && chain.v4PositionManager.toLowerCase() !== ZERO_ADDRESS ? chain.v4PositionManager : undefined;

  // V1 defaults to this chain's canonical Uniswap V3 position manager but stays editable (lockNFT accepts any
  // ERC-721 position manager). V2 accepts only the V3 and V4 managers, so there it is a two-option choice.
  const [pmAddress, setPmAddress] = useState<string>(chain.positionManagerAddress);
  const [tokenIdStr, setTokenIdStr] = useState("");
  const [unlockAt, setUnlockAt] = useState(() => localDatetime(24 * 30));
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"idle" | "checking" | "wallet" | "mining">("idle");
  const busy = stage !== "idle";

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

  const { writeContractAsync } = useWriteContractOnChain();

  // --- My LP locks, read on-chain, from each locker that has any ---
  const countV1 = useReadContract({
    address: lockerV1, abi: tokenLockerAbi, functionName: "getNFTLockCount", chainId: chain.chainId,
    query: { enabled: Boolean(lockerV1) },
  });
  const countV2 = useReadContract({
    address: lockerV2, abi: v2Abis.tokenLockerV2, functionName: "getPositionLockCount", chainId: chain.chainId,
    query: { enabled: Boolean(lockerV2) },
  });
  const nV1 = lockerV1 ? Number((countV1.data as bigint | undefined) ?? 0n) : 0;
  const nV2 = lockerV2 ? Number((countV2.data as bigint | undefined) ?? 0n) : 0;
  // ids are 1-indexed on both lockers
  const idsV1 = useMemo(() => Array.from({ length: nV1 }, (_, i) => i + 1), [nV1]);
  const idsV2 = useMemo(() => Array.from({ length: nV2 }, (_, i) => i + 1), [nV2]);
  const locksV1 = useReadContracts({
    contracts: idsV1.map((id) => ({ address: lockerV1!, abi: tokenLockerAbi, functionName: "nftLocks" as const, args: [BigInt(id)], chainId: chain.chainId })),
    query: { enabled: nV1 > 0 },
  });
  const locksV2 = useReadContracts({
    contracts: idsV2.map((id) => ({ address: lockerV2!, abi: v2Abis.tokenLockerV2, functionName: "positionLocks" as const, args: [BigInt(id)], chainId: chain.chainId })),
    query: { enabled: nV2 > 0 },
  });

  const myLocks = useMemo(() => {
    if (!sender) return [];
    const collect = (locker: `0x${string}` | undefined, ids: number[], data: readonly { result?: unknown }[] | undefined) =>
      !locker || !data
        ? []
        : data
            .map((r, i) => ({ id: ids[i], t: r.result as NFTLockTuple | undefined }))
            .filter((x) => x.t && x.t[2].toLowerCase() === sender.toLowerCase())
            .map((x) => ({ locker, id: x.id, positionManager: x.t![0], tokenId: x.t![1], unlockTime: x.t![3], withdrawn: x.t![4] }));
    return [...collect(lockerV2, idsV2, locksV2.data), ...collect(lockerV1, idsV1, locksV1.data)];
  }, [locksV1.data, locksV2.data, idsV1, idsV2, lockerV1, lockerV2, sender]);

  const refreshLocks = () => {
    countV1.refetch();
    countV2.refetch();
    locksV1.refetch();
    locksV2.refetch();
  };

  async function handleApprove() {
    if (!pmValid || tokenId === null || !publicClient || !sender) return;
    setError(null);
    setStage("checking");
    try {
      const request = {
        address: pmAddress.trim() as `0x${string}`, abi: erc721Abi, functionName: "approve",
        args: [lockerAddress, tokenId], chainId: chain.chainId,
      } as const;
      await publicClient.simulateContract({ ...request, account: sender });
      setStage("wallet");
      const hash = await writeContractAsync(request);
      setStage("mining");
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (r.status !== "success") throw new Error("The approval reverted on chain.");
      await posQuery.refetch();
    } catch (err: any) {
      setError(lockerTxProblem(err, "approval"));
    } finally {
      setStage("idle");
    }
  }

  async function handleLock() {
    if (!pmValid || tokenId === null || !publicClient || !sender) return;
    setError(null);
    setStage("checking");
    try {
      const pm = pmAddress.trim() as `0x${string}`;
      const request = lockerV2
        ? ({
            address: lockerV2, abi: v2Abis.tokenLockerV2, functionName: "lockPosition",
            args: [pm, tokenId, BigInt(unlockTs)], value: lockFee, chainId: chain.chainId,
          } as const)
        : ({
            address: lockerAddress, abi: tokenLockerAbi, functionName: "lockNFT",
            args: [pm, tokenId, BigInt(unlockTs)], value: lockFee, chainId: chain.chainId,
          } as const);
      // Simulated before the wallet opens: a lock the locker would refuse is explained here, not after gas.
      await publicClient.simulateContract({ ...(request as any), account: sender });
      setStage("wallet");
      const hash = await writeContractAsync(request as any);
      setStage("mining");
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (r.status !== "success") throw new Error("The lock reverted on chain.");
      setTokenIdStr("");
      posQuery.refetch();
      refreshLocks();
    } catch (err: any) {
      setError(lockerTxProblem(err, "lock"));
    } finally {
      setStage("idle");
    }
  }

  return (
    <div className="space-y-4">
      <Panel className="space-y-3">
        <h3 className="font-display font-bold uppercase text-sm inline-flex items-center gap-1.5">
          <ImageIcon size={14} className="text-gold" /> Lock an LP position
        </h3>
        <p className="text-xs text-muted">
          Locks a Uniswap {lockerV2 ? "V3 or V4" : "V3"} liquidity position NFT for a chosen duration. The position keeps earning trading fees the
          whole time and you can take them out whenever you like — the position itself just can&rsquo;t move until its
          unlock date.
        </p>

        {lockerV2 && (
          <div>
            <label className="text-xs text-muted block mb-1">Position type</label>
            <select
              value={pmAddress.toLowerCase() === v4Manager?.toLowerCase() ? "v4" : "v3"}
              onChange={(e) => setPmAddress(e.target.value === "v4" && v4Manager ? v4Manager : chain.positionManagerAddress)}
              className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors [&>option]:bg-panel [&>option]:text-cream"
            >
              <option value="v3" className="bg-panel text-cream">Uniswap V3</option>
              {v4Manager && <option value="v4" className="bg-panel text-cream">Uniswap V4</option>}
            </select>
          </div>
        )}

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

        {!lockerV2 && (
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
        )}

        {needsApproval && ownsPosition ? (
          <Button variant="ghost" onClick={handleApprove} disabled={busy}>
            {stage === "checking" ? "Checking…" : stage === "wallet" ? "Confirm in your wallet…" : stage === "mining" ? "Approving… (waiting for confirmation)" : "Approve position"}
          </Button>
        ) : (
          <Button
            variant="gold"
            onClick={handleLock}
            disabled={!sender || !ownsPosition || unlockInPast || busy}
          >
            {stage === "checking" ? "Checking…" : stage === "wallet" ? "Confirm in your wallet…" : stage === "mining" ? "Locking… (waiting for confirmation)" : `Lock position (+${formatUnits(lockFee, 18)} ETH fee)`}
          </Button>
        )}
        {error && <p className="text-xs text-red-400">{error}</p>}
      </Panel>

      {myLocks.length > 0 && (
        <div>
          <h3 className="font-display font-bold uppercase text-sm mb-2">My locked positions</h3>
          <div className="space-y-3">
            {myLocks.map((l) => (
              <NFTLockRow key={`${l.locker}-${l.id}`} chain={chain} lock={l} isV2={l.locker === lockerV2} v4Manager={v4Manager} onChanged={refreshLocks} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function NFTLockRow({
  chain, lock, isV2, v4Manager, onChanged,
}: {
  chain: ChainUiConfig;
  lock: { locker: `0x${string}`; id: number; positionManager: `0x${string}`; tokenId: bigint; unlockTime: bigint; withdrawn: boolean };
  isV2: boolean;
  v4Manager: `0x${string}` | undefined;
  onChanged: () => void;
}) {
  const { address: sender } = useAccount();
  const publicClient = usePublicClient({ chainId: chain.chainId });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"checking" | "wallet" | "mining" | null>(null);
  const { writeContractAsync } = useWriteContractOnChain();

  const unlockDate = new Date(Number(lock.unlockTime) * 1000);
  const isUnlockable = !lock.withdrawn && Date.now() >= unlockDate.getTime();
  const isV4 = Boolean(v4Manager) && lock.positionManager.toLowerCase() === v4Manager!.toLowerCase();

  // Sent to the locker that holds this lock: V2 has unlockPosition / collectPositionFees, the original unlockNFT /
  // collectNFTFees. Simulated first and awaited on this chain with a time limit, like the other lock actions.
  async function call(kind: "unlock" | "collect") {
    if (!publicClient || !sender) return;
    setError(null);
    setBusy("checking");
    try {
      const request = (isV2
        ? { address: lock.locker, abi: v2Abis.tokenLockerV2, functionName: kind === "collect" ? "collectPositionFees" : "unlockPosition", args: kind === "collect" ? [BigInt(lock.id), sender] : [BigInt(lock.id)], chainId: chain.chainId }
        : { address: lock.locker, abi: tokenLockerAbi, functionName: kind === "collect" ? "collectNFTFees" : "unlockNFT", args: kind === "collect" ? [BigInt(lock.id), sender] : [BigInt(lock.id)], chainId: chain.chainId }) as any;
      await publicClient.simulateContract({ ...request, account: sender });
      setBusy("wallet");
      const hash = await writeContractAsync(request);
      setBusy("mining");
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (r.status !== "success") throw new Error("The transaction reverted on chain.");
      onChanged();
    } catch (err: any) {
      setError(lockerTxProblem(err, kind === "collect" ? "fee collection" : "unlock"));
    } finally {
      setBusy(null);
    }
  }
  const working = busy === "checking" ? "Checking…" : busy === "wallet" ? "Confirm in your wallet…" : "Working…";

  return (
    <Panel className="space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-bold">
          LP position <span className="text-ignite font-mono text-sm">#{lock.tokenId.toString()}</span>
          {isV2 && <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-muted">{isV4 ? "Uniswap V4" : "Uniswap V3"}</span>}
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
            {isV2
              ? "Trading fees can be collected any time, without unlocking — all of them go to your wallet; the platform takes no cut of LP fees."
              : "Trading fees can be collected any time, without unlocking — 10% of them goes to the platform, same as any other reward withdrawal here."}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => call("unlock")} disabled={!isUnlockable || busy !== null}>
              {busy !== null ? working : "Unlock"}
            </Button>
            <Button variant="ghost" onClick={() => call("collect")} disabled={!sender || busy !== null}>
              {busy !== null ? working : "Collect fees"}
            </Button>
          </div>
        </>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}
