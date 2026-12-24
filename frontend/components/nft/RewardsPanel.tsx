"use client";

// components/nft/RewardsPanel.tsx — the frontend for
// contracts/NFTRevenueDistributor.sol on a collection's own page. Two
// halves: "Deposit a reward" (anyone can fund a round — native ETH or any
// ERC-20 — split equally across every minted tokenId) and "Your rewards"
// (claim across every distribution for this collection, for every tokenId
// the connected wallet currently holds in it). No indexer table backs this
// yet — distributions are read directly on-chain (getDistributionCount +
// a batched distributions() read), which is fine at this feature's current
// scale (one shared contract, few distributions per collection).
import { useEffect, useMemo, useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { useAccount, useReadContract, useReadContracts, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { ChainUiConfig } from "@/config/chains";
import { erc20Abi, nftRevenueDistributorAbi } from "@/config/abis";
import { formatTokenAmount } from "@/lib/format";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

type DistributionTuple = readonly [
  collection: `0x${string}`,
  paymentToken: `0x${string}`,
  depositor: `0x${string}`,
  totalAmount: bigint,
  totalSupplyAtCreation: bigint,
  claimedAmount: bigint,
  createdAt: bigint,
  expiresAt: bigint,
  reclaimed: boolean,
  description: string,
];

export function RewardsPanel({
  chain, collectionAddress, ownedTokenIds,
}: {
  chain: ChainUiConfig;
  collectionAddress: `0x${string}`;
  // The connected wallet's own tokenIds in THIS collection (already known
  // to the page from its indexer-backed token list — no extra on-chain
  // ownership scan needed here).
  ownedTokenIds: string[];
}) {
  const { address: sender } = useAccount();
  const distributorAddress = chain.nftRevenueDistributorAddress;

  const countQuery = useReadContract({
    address: distributorAddress,
    abi: nftRevenueDistributorAbi,
    functionName: "getDistributionCount",
    chainId: chain.chainId,
    query: { enabled: Boolean(distributorAddress) },
  });
  const count = Number((countQuery.data as bigint | undefined) ?? 0n);

  // ids are 1-indexed (index 0 is burned) — read every distributions(i) in
  // one batch, then filter to this collection client-side.
  const ids = useMemo(() => Array.from({ length: count }, (_, i) => i + 1), [count]);
  const distributionsQuery = useReadContracts({
    contracts: distributorAddress
      ? ids.map((id) => ({ address: distributorAddress, abi: nftRevenueDistributorAbi, functionName: "distributions" as const, args: [BigInt(id)], chainId: chain.chainId }))
      : [],
    query: { enabled: Boolean(distributorAddress) && count > 0 },
  });

  const collectionDistributions = useMemo(() => {
    if (!distributionsQuery.data) return [];
    return distributionsQuery.data
      .map((r, i) => ({ id: ids[i], data: r.result as DistributionTuple | undefined }))
      .filter((d) => d.data && d.data[0].toLowerCase() === collectionAddress.toLowerCase())
      .map((d) => ({ id: d.id, ...tupleToDistribution(d.data!) }));
  }, [distributionsQuery.data, ids, collectionAddress]);

  return (
    <div className="space-y-4">
      <DepositRewardForm chain={chain} distributorAddress={distributorAddress} collectionAddress={collectionAddress} onDeposited={() => distributionsQuery.refetch()} />
      <ClaimRewardsList
        chain={chain}
        distributorAddress={distributorAddress}
        distributions={collectionDistributions}
        ownedTokenIds={ownedTokenIds}
        sender={sender}
      />
    </div>
  );
}

function tupleToDistribution(t: DistributionTuple) {
  return {
    collection: t[0],
    paymentToken: t[1],
    depositor: t[2],
    totalAmount: t[3],
    totalSupplyAtCreation: t[4],
    claimedAmount: t[5],
    createdAt: t[6],
    expiresAt: t[7],
    reclaimed: t[8],
    description: t[9],
  };
}

function DepositRewardForm({
  chain, distributorAddress, collectionAddress, onDeposited,
}: {
  chain: ChainUiConfig;
  distributorAddress: `0x${string}` | undefined;
  collectionAddress: `0x${string}`;
  onDeposited: () => void;
}) {
  const { address: sender } = useAccount();
  const [isEth, setIsEth] = useState(true);
  const [tokenAddress, setTokenAddress] = useState("");
  const [amountStr, setAmountStr] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  const tokenLooksValid = /^0x[a-fA-F0-9]{40}$/.test(tokenAddress.trim());
  const normalizedToken = isEth ? ZERO_ADDRESS : tokenLooksValid ? (tokenAddress.trim() as `0x${string}`) : undefined;

  const tokenInfoQuery = useReadContracts({
    contracts: normalizedToken && !isEth
      ? [
          { address: normalizedToken, abi: erc20Abi, functionName: "decimals", chainId: chain.chainId },
          { address: normalizedToken, abi: erc20Abi, functionName: "symbol", chainId: chain.chainId },
          { address: normalizedToken, abi: erc20Abi, functionName: "allowance", args: sender && distributorAddress ? [sender, distributorAddress] : undefined, chainId: chain.chainId },
        ]
      : [],
    query: { enabled: Boolean(normalizedToken) && !isEth },
  });
  const tokenDecimals = isEth ? 18 : (tokenInfoQuery.data?.[0]?.result as number | undefined) ?? 18;
  const tokenSymbol = isEth ? "ETH" : (tokenInfoQuery.data?.[1]?.result as string | undefined) ?? "";
  const allowance = (tokenInfoQuery.data?.[2]?.result as bigint | undefined) ?? 0n;

  const amount = useMemo(() => {
    try {
      return amountStr.trim() ? parseUnits(amountStr.trim(), tokenDecimals) : 0n;
    } catch {
      return 0n;
    }
  }, [amountStr, tokenDecimals]);

  const needsApproval = !isEth && amount > 0n && allowance < amount;

  const { writeContractAsync: writeApprove, isPending: isApproving } = useWriteContractOnChain();
  const { writeContractAsync: writeDeposit, isPending: isDepositing } = useWriteContractOnChain();
  const [hash, setHash] = useState<`0x${string}` | undefined>();
  const receipt = useWaitForTransactionReceipt({ hash, query: { enabled: Boolean(hash) } });

  async function handleApprove() {
    if (!normalizedToken || !distributorAddress) return;
    setError(null);
    try {
      await writeApprove({ address: normalizedToken, abi: erc20Abi, functionName: "approve", args: [distributorAddress, amount], chainId: chain.chainId });
      await tokenInfoQuery.refetch();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Approval failed");
    }
  }

  async function handleDeposit() {
    if (!distributorAddress || !normalizedToken || amount === 0n) return;
    setError(null);
    try {
      const depositHash = await writeDeposit({
        address: distributorAddress,
        abi: nftRevenueDistributorAbi,
        functionName: "createDistribution",
        args: [collectionAddress, normalizedToken, amount, description],
        value: isEth ? amount : 0n,
        chainId: chain.chainId,
      });
      setHash(depositHash);
    } catch (err: any) {
      setError(err?.shortMessage ?? "Deposit failed");
    }
  }

  useEffect(() => {
    if (!receipt.isSuccess || !hash) return;
    setHash(undefined);
    setAmountStr("");
    setDescription("");
    onDeposited();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  if (!distributorAddress) return null;

  return (
    <Panel className="space-y-3">
      <h3 className="font-display font-bold uppercase text-sm">Deposit a reward for holders</h3>
      <p className="text-xs text-muted">
        Anyone can fund a round — native ETH or any ERC-20 — split equally across every minted token. Each holder
        claims their share whenever they like; a 1% platform fee applies at claim time.
      </p>
      <div className="flex gap-2 text-xs">
        <button
          type="button"
          onClick={() => setIsEth(true)}
          className={`px-2.5 py-1 rounded-full border ${isEth ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted"}`}
        >
          ETH
        </button>
        <button
          type="button"
          onClick={() => setIsEth(false)}
          className={`px-2.5 py-1 rounded-full border ${!isEth ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted"}`}
        >
          ERC-20
        </button>
      </div>
      {!isEth && (
        <input
          value={tokenAddress}
          onChange={(e) => setTokenAddress(e.target.value)}
          placeholder="Reward token contract address (0x…)"
          className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <input
          type="text"
          inputMode="decimal"
          value={amountStr}
          onChange={(e) => setAmountStr(e.target.value)}
          placeholder={`Amount${tokenSymbol ? ` (${tokenSymbol})` : ""}`}
          className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
        />
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Description (optional)"
          className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm"
        />
      </div>
      {needsApproval ? (
        <Button variant="ghost" onClick={handleApprove} disabled={isApproving}>
          {isApproving ? "Approving…" : `Approve $${tokenSymbol}`}
        </Button>
      ) : (
        <Button
          variant="gold"
          onClick={handleDeposit}
          disabled={!sender || amount === 0n || (!isEth && !tokenLooksValid) || isDepositing || receipt.isLoading}
        >
          {isDepositing || receipt.isLoading ? "Depositing…" : "Deposit reward"}
        </Button>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}

function ClaimRewardsList({
  chain, distributorAddress, distributions, ownedTokenIds, sender,
}: {
  chain: ChainUiConfig;
  distributorAddress: `0x${string}` | undefined;
  distributions: Array<ReturnType<typeof tupleToDistribution> & { id: number }>;
  ownedTokenIds: string[];
  sender: `0x${string}` | undefined;
}) {
  if (!distributorAddress) return null;
  if (!sender) {
    return (
      <Panel>
        <p className="text-sm text-muted text-center py-2">Connect your wallet to see and claim your rewards.</p>
      </Panel>
    );
  }

  const now = Math.floor(Date.now() / 1000);
  const claimable = distributions.filter((d) => !d.reclaimed && Number(d.expiresAt) > now);

  return (
    <Panel className="space-y-3">
      <h3 className="font-display font-bold uppercase text-sm">Your rewards</h3>
      {ownedTokenIds.length === 0 ? (
        <p className="text-xs text-muted">You don&rsquo;t hold any tokens in this collection.</p>
      ) : claimable.length === 0 ? (
        <p className="text-xs text-muted">No active reward rounds for this collection yet.</p>
      ) : (
        <div className="space-y-3">
          {claimable.map((d) => (
            <DistributionRow key={d.id} chain={chain} distributorAddress={distributorAddress} distribution={d} ownedTokenIds={ownedTokenIds} />
          ))}
        </div>
      )}
    </Panel>
  );
}

function DistributionRow({
  chain, distributorAddress, distribution, ownedTokenIds,
}: {
  chain: ChainUiConfig;
  distributorAddress: `0x${string}`;
  distribution: ReturnType<typeof tupleToDistribution> & { id: number };
  ownedTokenIds: string[];
}) {
  const isEth = distribution.paymentToken.toLowerCase() === ZERO_ADDRESS;

  const tokenInfoQuery = useReadContracts({
    contracts: isEth ? [] : [{ address: distribution.paymentToken, abi: erc20Abi, functionName: "decimals" as const, chainId: chain.chainId }, { address: distribution.paymentToken, abi: erc20Abi, functionName: "symbol" as const, chainId: chain.chainId }],
    query: { enabled: !isEth },
  });
  const decimals = isEth ? 18 : (tokenInfoQuery.data?.[0]?.result as number | undefined) ?? 18;
  const symbol = isEth ? "ETH" : (tokenInfoQuery.data?.[1]?.result as string | undefined) ?? "token";

  const claimableQuery = useReadContracts({
    contracts: ownedTokenIds.map((tid) => ({
      address: distributorAddress,
      abi: nftRevenueDistributorAbi,
      functionName: "getClaimableAmount" as const,
      args: [BigInt(distribution.id), BigInt(tid)],
      chainId: chain.chainId,
    })),
  });

  const claimableTokenIds = ownedTokenIds.filter((_, i) => ((claimableQuery.data?.[i]?.result as bigint | undefined) ?? 0n) > 0n);
  const totalClaimable = ownedTokenIds.reduce((sum, _, i) => sum + ((claimableQuery.data?.[i]?.result as bigint | undefined) ?? 0n), 0n);

  const { writeContractAsync, isPending, data: hash } = useWriteContractOnChain();
  const receipt = useWaitForTransactionReceipt({ hash, query: { enabled: Boolean(hash) } });
  const [error, setError] = useState<string | null>(null);

  // Must be an effect keyed on isSuccess, not a bare render-time call —
  // `hash` here comes from useWriteContract's own `data` and is never
  // cleared, so refetching inline would re-fire on every single render
  // once a claim confirmed, in a permanent loop.
  useEffect(() => {
    if (receipt.isSuccess) claimableQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  async function handleClaim() {
    setError(null);
    try {
      if (claimableTokenIds.length === 1) {
        await writeContractAsync({
          address: distributorAddress,
          abi: nftRevenueDistributorAbi,
          functionName: "claim",
          args: [BigInt(distribution.id), BigInt(claimableTokenIds[0])],
          chainId: chain.chainId,
        });
      } else {
        await writeContractAsync({
          address: distributorAddress,
          abi: nftRevenueDistributorAbi,
          functionName: "batchClaim",
          args: [BigInt(distribution.id), claimableTokenIds.map((t) => BigInt(t))],
          chainId: chain.chainId,
        });
      }
    } catch (err: any) {
      setError(err?.shortMessage ?? "Claim failed");
    }
  }

  if (claimableTokenIds.length === 0) return null;

  return (
    <div className="flex items-center justify-between gap-3 border-t border-line pt-2 first:border-t-0 first:pt-0">
      <div className="text-xs">
        <p className="text-cream">{distribution.description || `Reward round #${distribution.id}`}</p>
        <p className="text-muted">
          {formatTokenAmount(totalClaimable, decimals)} ${symbol} across {claimableTokenIds.length} token{claimableTokenIds.length > 1 ? "s" : ""}
        </p>
      </div>
      <Button variant="ghost" onClick={handleClaim} disabled={isPending || receipt.isLoading}>
        {isPending || receipt.isLoading ? "Claiming…" : "Claim"}
      </Button>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}
