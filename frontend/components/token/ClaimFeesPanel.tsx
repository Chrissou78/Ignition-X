// components/token/ClaimFeesPanel.tsx
"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccount, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { Gift, Sprout, Flame } from "lucide-react";
import { zeroAddress, formatUnits } from "viem";
import { feeLockerAbi, launchFactoryAbi, stakingPoolAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { Panel } from "@/components/ui/Panel";
import { formatTokenAmount, formatNumber } from "@/lib/format";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { supabase } from "@/lib/supabase";
import { getChainRowId } from "@/lib/chainRowId";
import { burnsFilter, requireChainRowId } from "@/lib/historyFilters";

// FeeLocker.getPositionStats()'s totalTokenBurned/burnCount only reflect
// burns the FeeLocker CONTRACT ITSELF executed (auto_claim, always to
// address(0)) — it has no visibility into a holder sending tokens straight
// to the dead address (0x000...dEaD) on their own, which the indexer tracks
// separately in token_burns with source="spontaneous" (see
// indexer/src/indexer.ts's DEAD_ADDRESS check). Without this, "Total
// burned"/"Burn events" undercounted real burns — confirmed live against
// STAG's own token_burns rows.
function useSpontaneousBurnTotals(chain: ChainUiConfig, launchId: number | undefined) {
  const queryClient = useQueryClient();
  return useQuery<{ amount: bigint; count: number }>({
    queryKey: ["spontaneousBurnTotals", chain.slug, launchId],
    enabled: launchId !== undefined,
    staleTime: 30_000,
    queryFn: async () => {
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);
      const { data, error } = await supabase
        .from("token_burns")
        .select("amount")
        .match(burnsFilter(chainRowId, launchId as number))
        .eq("source", "spontaneous");
      if (error) throw error;
      const rows = data ?? [];
      return { amount: rows.reduce((sum, r) => sum + BigInt(r.amount), 0n), count: rows.length };
    },
  });
}

export function ClaimFeesPanel({
  chain,
  launchId,
  positionId,
  tokenAddress,
  symbol,
  decimals = 18,
  creatorFees = false,
}: {
  chain: ChainUiConfig;
  launchId: number | undefined;
  positionId: bigint | number | undefined;
  tokenAddress: `0x${string}`;
  symbol: string;
  decimals?: number;
  projectTokenIsToken0?: boolean | null;
  /** This launch pays its reward share to the creator, not a staking pool.
   *  Only the LABELS change — the amounts are the same field either way,
   *  since FeeLocker records what it sent to the reward target without
   *  caring which kind it is. Saying "to staking" on a launch that has no
   *  staking is how a correct number becomes a wrong statement. */
  creatorFees?: boolean;
}) {
  const feeLockerAddress = chain.feeLockerAddress;

  // The staking pool is where the token-side fee split above actually lands
  // — same lookup StakingPanel.tsx uses, just to surface a TVL figure and a
  // CTA here rather than the full stake/unstake UI.
  const { data: poolAddress } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "stakingPoolOf",
    args: [tokenAddress],
    chainId: chain.chainId,
    query: { enabled: !!tokenAddress },
  });
  const hasPool = !!poolAddress && poolAddress !== zeroAddress;

  const { data: totalStaked } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "totalStaked",
    chainId: chain.chainId,
    query: { enabled: hasPool },
  });

  // Normalize once — every downstream read needs a plain bigint, not the
  // wider bigint|number|undefined union the prop is typed as.
  const positionIdBigInt = positionId !== undefined ? BigInt(positionId) : undefined;

  // collectAndDistribute() is permissionless on FeeLocker (see StakingPool.sol/
  // FeeLocker.sol) — anyone can trigger it, they just don't receive anything
  // themselves (fees route entirely to burn/staking/platform per protocol
  // rules, never to the caller). Today this only happens via the indexer's
  // 4-hourly keeper or incidentally when someone stakes/unstakes/claims
  // (StakingPool's auto-harvest). This button lets any visitor force it now
  // instead of waiting, same on-chain call the keeper itself makes.
  const { address } = useAccount();
  const { writeContractAsync, isPending: isClaiming } = useWriteContractOnChain();
  const [claimHash, setClaimHash] = useState<`0x${string}` | undefined>();
  const [claimError, setClaimError] = useState<string | null>(null);
  const { isLoading: isClaimConfirming, isSuccess: claimSucceeded } = useWaitForTransactionReceipt({ hash: claimHash });

  const handleClaim = async () => {
    if (positionIdBigInt === undefined) return;
    setClaimError(null);
    try {
      const hash = await writeContractAsync({
        address: feeLockerAddress,
        abi: feeLockerAbi,
        functionName: "collectAndDistribute",
        args: [positionIdBigInt],
        chainId: chain.chainId,
      });
      setClaimHash(hash);
    } catch (err: any) {
      setClaimError(err?.shortMessage ?? err?.message ?? "Claim failed");
    }
  };

  const { data: statsRaw } = useReadContract({
    address: feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "getPositionStats",
    args: positionIdBigInt !== undefined ? [positionIdBigInt] : undefined,
    chainId: chain.chainId,
    query: { enabled: positionIdBigInt !== undefined },
  });

  // Field order matches FeeLocker.sol's getPositionStats return signature
  // exactly: totalTokenBurned, burnCount, totalTokenClaimedToStaking,
  // totalWethClaimedToStaking, totalWethClaimedToPlatform, claimCount.
  // (The previous mapping here was rotated by one position — every field
  // except burnCount read from the wrong index. It looked fine for "Total
  // burned" only because burn and staking amounts are nearly identical
  // under the default 50/50 split, which masked the shift.)
  const stats = statsRaw
    ? {
        totalTokenBurned: (statsRaw as any)[0] as bigint,
        burnCount: Number((statsRaw as any)[1]),
        totalTokenClaimedToStaking: (statsRaw as any)[2] as bigint,
        totalWethClaimedToStaking: (statsRaw as any)[3] as bigint,
        totalWethClaimedToPlatform: (statsRaw as any)[4] as bigint,
        claimCount: Number((statsRaw as any)[5]),
      }
    : null;

  const { data: spontaneousBurns } = useSpontaneousBurnTotals(chain, launchId);
  // Combined total = FeeLocker's own auto_claim counter + spontaneous
  // dead-wallet burns the indexer tracked separately — see
  // useSpontaneousBurnTotals above for why neither source alone is complete.
  const combinedTotalBurned = (stats ? stats.totalTokenBurned : 0n) + (spontaneousBurns?.amount ?? 0n);
  const combinedBurnCount = (stats ? stats.burnCount : 0) + (spontaneousBurns?.count ?? 0);

  // Real, on-chain-derived split — not the protocol's configured bps, but
  // how history has actually broken down so far (burn vs. staking vs.
  // platform), so the bar never shows a number the contract hasn't paid out.
  const tokenBurned = stats ? Number(stats.totalTokenBurned) : 0;
  const tokenStaking = stats ? Number(stats.totalTokenClaimedToStaking) : 0;
  const tokenTotal = tokenBurned + tokenStaking;
  const burnPct = tokenTotal > 0 ? (tokenBurned / tokenTotal) * 100 : 0;

  const wethStaking = stats ? Number(stats.totalWethClaimedToStaking) : 0;
  const wethPlatform = stats ? Number(stats.totalWethClaimedToPlatform) : 0;
  const wethTotal = wethStaking + wethPlatform;
  const wethStakingPct = wethTotal > 0 ? (wethStaking / wethTotal) * 100 : 0;

  if (!stats) return null;

  return (
    <Panel className="mt-4">
      <h3 className="text-sm font-bold text-gold mb-3 inline-flex items-center gap-1.5">
        <Gift size={15} /> Fee Distribution
      </h3>

      {tokenTotal > 0 && (
        <div className="mb-4">
          <div className="flex justify-between text-[11px] text-muted mb-1">
            <span>{symbol} · burned vs. {creatorFees ? "creator" : "staking"}</span>
          </div>
          <div className="flex h-3 rounded-full overflow-hidden border border-line">
            <div className="bg-grad-chrome" style={{ width: `${burnPct}%` }} />
            <div className="bg-grad-ignite" style={{ width: `${100 - burnPct}%` }} />
          </div>
        </div>
      )}
      {wethTotal > 0 && (
        <div className="mb-4">
          <div className="flex justify-between text-[11px] text-muted mb-1">
            <span>WETH · staking vs. platform</span>
          </div>
          <div className="flex h-3 rounded-full overflow-hidden border border-line">
            {/* Fee split colours: rewards blue, platform chrome. */}
            <div className="bg-grad-ignite" style={{ width: `${wethStakingPct}%` }} />
            <div className="bg-grad-chrome" style={{ width: `${100 - wethStakingPct}%` }} />
          </div>
        </div>
      )}
      <p className="text-xs text-muted mb-3">
        LP fees on this position are collected and distributed automatically — {symbol} splits between burn and the
        staking pool, WETH splits between the staking pool and the platform. Nothing pays out to an individual wallet;
        this button just triggers that same distribution early instead of waiting for the scheduled run.
      </p>

      <button
        type="button"
        onClick={handleClaim}
        disabled={!address || positionIdBigInt === undefined || isClaiming || isClaimConfirming}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-chrome border border-silver/45 bg-white/[0.05] rounded-full px-3 py-1.5 hover:bg-white/[0.10] transition-colors disabled:opacity-50"
      >
        <Flame size={13} />
        {isClaiming ? "Confirm in wallet…" : isClaimConfirming ? "Claiming…" : "Claim fees now"}
      </button>
      {claimError && <p className="text-xs text-red-400 mb-3">{claimError}</p>}
      {claimSucceeded && <p className="text-xs text-green-lite mb-3">Distributed — stats above will update shortly.</p>}

      <div className="border-t border-line pt-4 grid grid-cols-2 gap-3 text-xs">
        <Stat label="Total burned" value={`${formatTokenAmount(combinedTotalBurned, decimals)} ${symbol}`} />
        <Stat label="Burn events" value={formatNumber(combinedBurnCount)} />
        <Stat label="Total distributions" value={formatNumber(stats.claimCount)} />
        <Stat
          label={`To ${creatorFees ? "creator" : "staking"} (${symbol})`}
          value={formatTokenAmount(stats.totalTokenClaimedToStaking, decimals)}
        />
        <Stat
          label={`To ${creatorFees ? "creator" : "staking"} (WETH)`}
          value={formatTokenAmount(stats.totalWethClaimedToStaking, 18)}
        />
        <Stat label="To platform (WETH)" value={formatTokenAmount(stats.totalWethClaimedToPlatform, 18)} />
      </div>

      {hasPool && (
        <div className="border-t border-line mt-4 pt-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-muted text-xs">Staked</div>
            <div className="font-mono text-text text-sm">
              {totalStaked !== undefined ? `${formatTokenAmount(totalStaked as bigint, decimals, 0)} ${symbol}` : "…"}
            </div>
            {totalStaked !== undefined && (
              <div className="text-muted text-[11px] mt-0.5">
                {((Number(formatUnits(totalStaked as bigint, decimals)) / PROJECT_SUPPLY) * 100).toFixed(2)}% of supply
              </div>
            )}
          </div>
          <Link
            href={`/${chain.slug}/stake`}
            className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-gold border border-gold/45 bg-gold/[0.07] rounded-full px-3 py-1.5 hover:bg-gold/[0.14] transition-colors shrink-0"
          >
            <Sprout size={13} /> Stake to Earn
          </Link>
        </div>
      )}
    </Panel>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="font-mono text-text">{value}</div>
    </div>
  );
}
