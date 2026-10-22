// components/stake/StakingPanel.tsx
"use client";

import { useMemo, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { useQueryClient } from "@tanstack/react-query";
import { parseUnits, formatUnits, zeroAddress } from "viem";
import { Check } from "lucide-react";
import { erc20Abi, launchFactoryAbi, stakingPoolAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { formatTokenAmount } from "@/lib/format";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useStakingRewardHistory, useStakingRewardLifetime } from "@/hooks/useStakingRewardHistory";
import { calculateApy } from "@/lib/stakingApy";
import { usePoolLifetimeRewards } from "@/hooks/usePoolLifetimeRewards";
import { usePoolAccruedFees } from "@/hooks/usePoolAccruedFees";
import { usePoolTokenOrder } from "@/hooks/usePoolTokenOrder";
import { usePoolPrice } from "@/hooks/usePoolPrice";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { setOwnStakePosition } from "@/hooks/useOwnActivity";

export function StakingPanel({
  chain,
  launchId,
  tokenAddress,
  symbol,
  decimals = 18,
  onChange,
}: {
  chain: ChainUiConfig;
  // Used only to look up real reward history for the APY estimate below —
  // everything else in this panel reads live on-chain state and never
  // needed a launch id before.
  launchId: number | string;
  tokenAddress: `0x${string}`;
  symbol: string;
  decimals?: number;
  // Lets the parent (the profile page's one-line summary row, shown before
  // this panel is even expanded) refresh once a stake/unstake/convert lands
  // — otherwise that row only ever picks up the change on a full page reload.
  onChange?: () => void;
}) {
  const { address } = useAccount();
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId: chain.chainId });

  const { data: poolAddress, isLoading: isPoolLoading } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "stakingPoolOf",
    args: [tokenAddress],
    chainId: chain.chainId,
    query: { enabled: !!tokenAddress },
  });

  const hasPool = !!poolAddress && poolAddress !== zeroAddress;

  const { data: info, refetch: refetchInfo } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "userInfo",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasPool && !!address },
  });

  const { data: pending, refetch: refetchPending } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "pendingRewards",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasPool && !!address },
  });

  const { data: freeBal, refetch: refetchFree } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "freeBalance",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasPool && !!address },
  });

  const { data: lockHead } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "lockHead",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasPool && !!address },
  });

  const { data: locks } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "getLocks",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasPool && !!address },
  });

  const activeLocks = useMemo(() => {
    if (!locks || lockHead === undefined) return [];
    return (locks as { amount: bigint; unlockAt: bigint }[]).slice(Number(lockHead));
  }, [locks, lockHead]);

  // --- APY estimate ---
  // Real reward inflow over a trailing (up to) 30-day window, annualized
  // against the pool's current total staked value — not a single
  // instantaneous on-chain snapshot, which can't express a rate at all.
  const { data: totalStakedRaw } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "totalStaked",
    chainId: chain.chainId,
    query: { enabled: hasPool },
  });
  const totalStaked = (totalStakedRaw as bigint) ?? 0n;

  // WETH only. The project token is deliberately NOT requested here: batching
  // it behind WETH is what made it come back unpriced (Dexscreener caps a
  // multi-token response at 30 pairs and WETH fills them), and the APY no
  // longer needs a USD price for it at all — see the calculation below. This
  // is kept solely to express WETH amounts in dollars for display.
  const { data: prices } = useTokenPrices(
    hasPool
      ? [{ address: chain.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any]
      : []
  );
  const wethUsdPrice = prices?.[chain.wethAddress.toLowerCase()];

  const { data: rewardHistory } = useStakingRewardHistory(chain, hasPool ? Number(launchId) : undefined, decimals);
  // Every reward that actually reached stakers, ever. Preferred over
  // FeeLocker's totals — see the note where it is used.
  const { data: rewardLifetime } = useStakingRewardLifetime(chain, hasPool ? Number(launchId) : undefined, decimals);

  // Lifetime totals straight from FeeLocker — complete by construction, so the
  // pool rate survives a pool whose distributions all predate the 30-day
  // window rewardHistory looks at, or predate the indexer tracking them.
  const { data: lifetime } = usePoolLifetimeRewards(chain, hasPool ? launchId : undefined, decimals);
  // Pure address comparison, no call.
  const { projectTokenIsToken0 } = usePoolTokenOrder(tokenAddress, chain.wethAddress);
  // Fees the pool has already earned but nobody has claimed. This is what
  // lets a rate exist before the first distribution.
  // nftTokenId, not positionId — collect() addresses the Uniswap NFT, and
  // passing the FeeLocker position id here made this read fail silently, so
  // the APY has been running on distributed rewards alone.
  const accrued = usePoolAccruedFees(chain, lifetime?.nftTokenId, projectTokenIsToken0, decimals);
  // The token's price in WETH, straight from the pool tick. This is what
  // makes the APY independent of any external price feed.
  // The staking pool applies a SECOND split that FeeLocker's totals know
  // nothing about: notifyReward() sends only stakerShareBps of the token side
  // to tokenPerTokenStored and puts the rest in bonusReserve. Using
  // FeeLocker's to-staking total as the staker reward therefore overstates it
  // — confirmed on ToePix, where bonusReserve held exactly half of what
  // FeeLocker had sent. WETH is NOT carved out; the whole amount goes to
  // wethPerTokenStored.
  const { data: stakerShareBpsRaw } = useReadContract({
    address: hasPool ? (poolAddress as `0x${string}`) : undefined,
    abi: stakingPoolAbi,
    functionName: "stakerShareBps",
    chainId: chain.chainId,
    query: { enabled: hasPool },
  });
  // Defaults to zero rather than 100% while unread: overstating what stakers
  // earn is the worse error.
  const stakerShare = stakerShareBpsRaw === undefined ? 0 : Number(stakerShareBpsRaw) / 10000;

  // The UNISWAP pool, not `poolAddress` — which in this component is the
  // StakingPool every other read here targets. Passing that one to
  // usePoolPrice meant calling slot0() on a contract that has no slot0: the
  // read reverted, price came back null, and the APY returned at its
  // `!tokenPriceInWeth` gate for every staking pool on the site. The panel
  // then told the user the pool "hasn't earned any trading fees so far",
  // which was false — ToePix had 35 indexed RewardNotified events at the time.
  const { price: tokenPriceInWeth } = usePoolPrice(
    lifetime?.uniswapPoolAddress,
    projectTokenIsToken0,
    chain.chainId
  );

  // Two rates, because one of them stops existing exactly when a pool most
  // needs a number to show. The staker rate divides by what is staked, so an
  // empty pool has none; the pool rate divides by market cap, so it is always
  // defined and does not swing every time somebody stakes or leaves.
  // See lib/stakingApy.ts.
  const apy = useMemo(() => {
    // Valued entirely in WETH, using the pool's own on-chain price.
    //
    // This used to require a USD price for the project token, which came from
    // Dexscreener. Dexscreener caps a multi-token response at 30 pairs, and
    // this panel asked for WETH and the project token together — WETH has
    // thousands of pairs, so a young token was crowded out and came back with
    // NO price, and the whole estimate silently disappeared. Verified against
    // ToePix: priced fine alone, absent when batched behind WETH.
    //
    // An APY is a ratio, so the unit cancels. Denominating in WETH removes the
    // feed, and the tick is always readable.
    if (!tokenPriceInWeth || tokenPriceInWeth <= 0) return null;

    const stakedValue = Number(formatUnits(totalStaked, decimals)) * tokenPriceInWeth;
    // Circulating, not total: the burned tokens are gone and counting them
    // in the market cap understates every rate measured against it.
    const circulating = Math.max(1, PROJECT_SUPPLY - (lifetime?.tokenBurned ?? 0));
    const marketCapValue = tokenPriceInWeth * circulating;

    // Staker rate: recent window, because it answers "what am I earning now".
    const windowed = rewardHistory
      ? calculateApy({
          // rewardHistory.totalTokenRewards comes from RewardNotified's
          // tokenToRewards field, which is already post-stakerShareBps — so
          // this one must NOT be scaled again.
          rewardValueOverWindow:
            rewardHistory.totalWeth + rewardHistory.totalTokenRewards * tokenPriceInWeth,
          windowDays: rewardHistory.windowDays,
          totalStakedValue: stakedValue,
          marketCapValue,
        })
      : null;

    // Pool rate: everything the pool has EARNED over its life — what has been
    // distributed, plus what is sitting in the position waiting to be. The
    // second half is why a rate can exist before the first distribution.
    // What has actually reached stakers.
    //
    // Two sources, and they disagree in a way that matters:
    //
    //  - The indexed RewardNotified events are exact. They fire only on the
    //    path that credits stakers, and their token figure is already net of
    //    stakerShareBps. When totalStaked is zero, notifyReward forwards the
    //    whole reward to TREASURY and emits nothing here — correctly, since
    //    no staker received it.
    //  - FeeLocker's lifetime to-staking totals still count those diverted
    //    rewards, and are pre-stakerShareBps.
    //
    // So the events are the authority. FeeLocker is the fallback for a pool
    // whose events predate the indexer tracking them, with the split applied
    // — an over-estimate, flagged as such rather than presented as exact.
    const distributedValue = rewardLifetime
      ? rewardLifetime.totalWeth + rewardLifetime.totalTokenRewards * tokenPriceInWeth
      : lifetime
        ? lifetime.wethToStaking + lifetime.tokenToStaking * stakerShare * tokenPriceInWeth
        : 0;
    const pendingValue =
      accrued.wethToStakingShare + accrued.tokenToStakingShare * stakerShare * tokenPriceInWeth;
    const earnedValue = distributedValue + pendingValue;

    // Age matched to the source: the events measure from the first actual
    // distribution, FeeLocker's totals from launch.
    const earnedOverDays = rewardLifetime ? rewardLifetime.lifetimeDays : lifetime?.ageDays ?? 0;

    const lifetimeApy =
      earnedOverDays > 0 && earnedValue > 0
        ? calculateApy({
            rewardValueOverWindow: earnedValue,
            windowDays: earnedOverDays,
            totalStakedValue: stakedValue,
            marketCapValue,
          })
        : null;

    if (!windowed && !lifetimeApy) return null;
    return {
      stakerPct: windowed?.stakerPct ?? null,
      poolPct: lifetimeApy?.poolPct ?? windowed?.poolPct ?? null,
      stakedShareOfMcPct: (lifetimeApy ?? windowed)?.stakedShareOfMcPct ?? null,
      windowDays: rewardHistory?.windowDays ?? 0,
      lifetimeDays: earnedOverDays,
      // False when the rate had to fall back to FeeLocker's totals, which
      // count rewards diverted to treasury and so read high.
      exact: Boolean(rewardLifetime),
      poolIsLifetime: Boolean(lifetimeApy),
      // True when the rate leans on fees earned but never distributed — real
      // and earned, but not yet paid to anyone.
      includesUnclaimed: pendingValue > 0,
    };
  }, [rewardHistory, rewardLifetime, lifetime, accrued, stakerShare, tokenPriceInWeth, totalStaked, decimals]);

  // --- Wallet balance / allowance for the staking token (stake/unstake only) ---
  const { data: walletBalance, refetch: refetchWalletBalance } = useReadContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
    query: { enabled: !!address },
  });

  const { data: allowance, refetch: refetchAllowance } = useReadContract({
    address: tokenAddress,
    abi: erc20Abi,
    functionName: "allowance",
    args: address && poolAddress ? [address, poolAddress as `0x${string}`] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasPool && !!address },
  });

  const staked = info?.[0] ?? 0n;
  const pendingWeth = pending?.[0] ?? 0n;
  const pendingToken = pending?.[1] ?? 0n;
  const free = (freeBal as bigint) ?? 0n;
  const wallet = (walletBalance as bigint) ?? 0n;

  // --- Stake / unstake amounts — separate inputs so a stake attempt never
  // shows the unstake side's "exceeds unstakeable balance" warning (and
  // vice versa). They used to share one field, which meant typing an amount
  // to stake for the first time (free balance still 0) surfaced a scary,
  // irrelevant "Exceeds unstakeable balance (0 X)" message even though the
  // Stake button itself was perfectly usable.
  const [stakeAmountStr, setStakeAmountStr] = useState("");
  const stakeAmount = useMemo(() => {
    try {
      return stakeAmountStr ? parseUnits(stakeAmountStr, decimals) : 0n;
    } catch {
      return 0n;
    }
  }, [stakeAmountStr, decimals]);

  const [unstakeAmountStr, setUnstakeAmountStr] = useState("");
  const unstakeAmount = useMemo(() => {
    try {
      return unstakeAmountStr ? parseUnits(unstakeAmountStr, decimals) : 0n;
    } catch {
      return 0n;
    }
  }, [unstakeAmountStr, decimals]);

  const exceedsWalletForStake = stakeAmount > wallet;
  const exceedsFreeForUnstake = unstakeAmount > free;

  const needsApproval = hasPool && stakeAmount > 0n && !exceedsWalletForStake && (allowance as bigint | undefined ?? 0n) < stakeAmount;

  const { writeContract: approveStake, data: approveHash, isPending: isApproving } = useWriteContractOnChain();
  const { isLoading: isApproveConfirming, isSuccess: approveSucceeded } = useWaitForTransactionReceipt({
    hash: approveHash,
    query: { enabled: !!approveHash },
  });

  const { writeContract: stakeWrite, data: stakeHash, isPending: isStaking, reset: resetStake } = useWriteContractOnChain();
  const { isLoading: isStakeConfirming, isSuccess: stakeSucceeded, data: stakeReceipt } = useWaitForTransactionReceipt({
    hash: stakeHash,
    query: { enabled: !!stakeHash },
  });

  const { writeContract: unstakeWrite, data: unstakeHash, isPending: isUnstaking, reset: resetUnstake } = useWriteContractOnChain();
  const { isLoading: isUnstakeConfirming, isSuccess: unstakeSucceeded, data: unstakeReceipt } = useWaitForTransactionReceipt({
    hash: unstakeHash,
    query: { enabled: !!unstakeHash },
  });

  const { writeContract: claimWrite, data: claimHash, isPending: isClaiming, reset: resetClaim } = useWriteContractOnChain();
  const { isLoading: isClaimConfirming, isSuccess: claimSucceeded, data: claimReceipt } = useWaitForTransactionReceipt({
    hash: claimHash,
    query: { enabled: !!claimHash },
  });

  // The parent's own summary (wallet balance / staked amount, e.g. the
  // profile page's one-line row before this panel is expanded) is driven by
  // an off-chain indexer, not these direct contract reads — it polls every
  // ~8s, so a single onChange() called the instant a tx confirms usually
  // fires before the indexer has even seen that block yet and just re-reads
  // the same stale row. A real-world indexer pass (multiple chains/launches
  // processed per tick, plus its own confirmations delay) can take longer
  // than a short burst accounts for, so this retries over ~2 minutes rather
  // than giving up after ~25s.
  const RETRY_DELAYS_MS = [3000, 8000, 15000, 25000, 40000, 60000, 90000, 120000];
  const scheduleParentRefresh = () => {
    onChange?.();
    for (const delay of RETRY_DELAYS_MS) {
      setTimeout(() => onChange?.(), delay);
    }
  };

  const refetchAll = (receipt?: { transactionHash: `0x${string}`; blockNumber: bigint }) => {
    refetchInfo();
    refetchWalletBalance();
    // The stake and wallet balance at the receipt's block (never "latest", which a node a block behind would answer
    // from before the transaction) also stand in for the stake page's indexed summary row until the indexer has
    // them (hooks/useOwnActivity.ts, lib/ownStake.ts). Best effort.
    if (receipt && address && publicClient && hasPool) {
      const chainId = chain.chainId;
      Promise.all([
        publicClient.readContract({
          address: poolAddress as `0x${string}`, abi: stakingPoolAbi, functionName: "userInfo", args: [address], blockNumber: receipt.blockNumber,
        }) as Promise<readonly bigint[]>,
        publicClient.readContract({
          address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [address], blockNumber: receipt.blockNumber,
        }) as Promise<bigint>,
      ])
        .then(([info, walletNow]) => {
          const stakedNow = info?.[0];
          if (stakedNow === undefined) return;
          setOwnStakePosition(queryClient, chainId, tokenAddress, {
            wallet: address,
            balance: Number(formatUnits(walletNow, decimals)),
            staked: Number(formatUnits(stakedNow, decimals)),
            at: Date.now(),
            txHash: receipt.transactionHash,
            blockNumber: receipt.blockNumber.toString(),
          });
        })
        .catch(() => {});
    }
    refetchPending();
    refetchFree();
    refetchAllowance();
    scheduleParentRefresh();
  };

  // Clearing the typed amount alongside the refetch matters: leaving e.g.
  // "1000000" in the stake input after a successful stake-everything tx
  // meant the freshly-refetched (now ~0) wallet balance made that stale
  // amount look like it "exceeds wallet balance" — a false error shown
  // right after a stake that had already succeeded.
  if (approveSucceeded) refetchAllowance();
  if (stakeSucceeded) { refetchAll(stakeReceipt); resetStake(); setStakeAmountStr(""); }
  if (unstakeSucceeded) { refetchAll(unstakeReceipt); resetUnstake(); setUnstakeAmountStr(""); }
  if (claimSucceeded) { refetchAll(claimReceipt); resetClaim(); }

  const handleApprove = () => {
    if (!poolAddress || stakeAmount === 0n) return;
    // Approve only the currently-typed amount, not an unlimited allowance —
    // a fresh approve tx is needed if the amount later changes, but the
    // pool never holds standing permission to pull more than intended.
    approveStake({ address: tokenAddress, abi: erc20Abi, functionName: "approve", args: [poolAddress as `0x${string}`, stakeAmount], chainId: chain.chainId });
  };
  const handleStake = () => {
    if (!poolAddress || stakeAmount === 0n || exceedsWalletForStake) return;
    stakeWrite({ address: poolAddress as `0x${string}`, abi: stakingPoolAbi, functionName: "stake", args: [stakeAmount], chainId: chain.chainId });
  };
  const handleUnstake = () => {
    if (!poolAddress || unstakeAmount === 0n || exceedsFreeForUnstake) return;
    unstakeWrite({ address: poolAddress as `0x${string}`, abi: stakingPoolAbi, functionName: "unstake", args: [unstakeAmount], chainId: chain.chainId });
  };
  const handleClaim = () => {
    if (!poolAddress) return;
    claimWrite({ address: poolAddress as `0x${string}`, abi: stakingPoolAbi, functionName: "claim", chainId: chain.chainId });
  };

  // ---------------------------------------------------------------
  // Bonus conversion — confirmed against source: convertToBonus draws
  // from the caller's ALREADY-ACCRUED pendingWeth reward inside the
  // contract (u.pendingWeth -= wethAmount), never from the wallet. No
  // transferFrom, no approval, no wallet-balance check. There's a SECOND
  // cap beyond the user's own pending WETH reward though — the contract
  // also reverts (BonusReserveInsufficient) if the quoted token payout
  // exceeds `bonusReserve`, the pool's own remaining bonus-token supply.
  // That's a shared, protocol-wide pool, not per-user, so it can run out
  // independently of how much WETH any one user has pending.
  // ---------------------------------------------------------------
  const { data: bonusReserve } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "bonusReserve",
    chainId: chain.chainId,
    query: { enabled: hasPool },
  });
  const reserve = (bonusReserve as bigint) ?? 0n;

  const [wethAmountStr, setWethAmountStr] = useState("");
  const wethAmount = useMemo(() => {
    try {
      return wethAmountStr ? parseUnits(wethAmountStr, 18) : 0n;
    } catch {
      return 0n;
    }
  }, [wethAmountStr]);

  const exceedsPendingForConvert = wethAmount > pendingWeth;

  const { data: quotedTokens } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "quoteBonusTokens",
    args: [wethAmount],
    chainId: chain.chainId,
    query: { enabled: hasPool && wethAmount > 0n },
  });

  // Quoted against the FULL pending reward (not just whatever's currently
  // typed) purely to size the "Max" button — _quoteBonusTokens is linear in
  // wethAmount (a live-TWAP rate applied to the input), so scaling this same
  // quote down by (reserve / quotedForFullPending) gives the largest WETH
  // amount that still fits the reserve, without needing an on-chain inverse.
  // It's an approximation (the TWAP can move between this read and the
  // actual tx), which is exactly why exceedsBonusReserve below re-checks the
  // CURRENTLY typed amount's own live quote before enabling Convert at all.
  const { data: quotedForFullPending } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "quoteBonusTokens",
    args: [pendingWeth],
    chainId: chain.chainId,
    query: { enabled: hasPool && pendingWeth > 0n },
  });

  const maxConvertibleWeth = useMemo(() => {
    const quoted = (quotedForFullPending as bigint) ?? 0n;
    if (pendingWeth === 0n) return 0n;
    if (quoted === 0n || quoted <= reserve) return pendingWeth;
    return (pendingWeth * reserve) / quoted;
  }, [pendingWeth, quotedForFullPending, reserve]);

  const exceedsBonusReserve = (quotedTokens as bigint | undefined) !== undefined && (quotedTokens as bigint) > reserve;

  const { writeContract: convertWrite, data: convertHash, isPending: isConverting, reset: resetConvert } = useWriteContractOnChain();
  const { isLoading: isConvertConfirming, isSuccess: convertSucceeded } = useWaitForTransactionReceipt({
    hash: convertHash,
    query: { enabled: !!convertHash },
  });
  if (convertSucceeded) { refetchAll(); resetConvert(); setWethAmountStr(""); }

  const handleConvert = () => {
    if (!poolAddress || wethAmount === 0n || exceedsPendingForConvert || exceedsBonusReserve) return;
    convertWrite({ address: poolAddress as `0x${string}`, abi: stakingPoolAbi, functionName: "convertToBonus", args: [wethAmount], chainId: chain.chainId });
  };

  if (isPoolLoading) return <Panel className="mt-3"><p className="text-xs text-muted">Checking staking availability…</p></Panel>;
  if (!hasPool) return <Panel className="mt-3"><p className="text-xs text-muted">No staking pool exists for {symbol} yet.</p></Panel>;

  // Progressive disclosure: a wallet with nothing staked yet has no use for
  // an Unstake box, and Claim/Convert are meaningless with nothing accrued —
  // showing them empty just adds noise to what's otherwise a one-action page.
  const hasRewards = pendingWeth > 0n || pendingToken > 0n;

  return (
    <Panel className="mt-3 space-y-4">
      {apy !== null && (apy.stakerPct !== null || apy.poolPct !== null) && (
        <div className="border border-gold/40 bg-gold/[0.06] rounded-lg px-3 py-2 space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-gold-lite font-bold">
                {apy.stakerPct !== null ? "Staker APY" : "Pool APY"}
              </div>
              <div className="text-[10px] text-muted">
                {apy.stakerPct !== null
                  ? "What you'd earn on what you stake"
                  : "What this pool pays out, measured against the token's market cap"}
              </div>
            </div>
            <div className="text-xl font-black text-gold font-mono">
              {(apy.stakerPct ?? apy.poolPct ?? 0).toFixed(1)}%
            </div>
          </div>

          {/* Both numbers together once there IS stake: the staker rate is what
              a staker acts on, but it swings with how much is staked, so the
              pool rate is shown alongside as the stable one. */}
          {apy.stakerPct !== null && apy.poolPct !== null && (
            <div className="flex items-center justify-between border-t border-gold/20 pt-1.5">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-muted font-bold">Pool APY</div>
                <div className="text-[10px] text-muted">
                  Against market cap — doesn&rsquo;t move when people stake or leave
                </div>
              </div>
              <div className="text-sm font-bold text-cream font-mono">{apy.poolPct.toFixed(2)}%</div>
            </div>
          )}

          <div className="text-[10px] text-muted border-t border-gold/20 pt-1.5">
            {apy.stakerPct !== null
              ? `Staker rate annualized from ${apy.windowDays < 1.5 ? "under a day" : `${Math.round(apy.windowDays)} day${Math.round(apy.windowDays) === 1 ? "" : "s"}`} of real reward history`
              : `Pool rate annualized from everything this pool has been paid over ${Math.round(apy.lifetimeDays)} day${Math.round(apy.lifetimeDays) === 1 ? "" : "s"}`}
            {apy.windowDays < 7 && " — low-confidence, still early"}
            {apy.stakerPct === null && ". Nothing is staked yet, so there's no per-staker rate — stake first and you'd take the whole payout."}
            {/* Said plainly rather than left implied: the fallback counts
                rewards that were forwarded to treasury because nothing was
                staked at the time, so it reads high. */}
            {!apy.exact &&
              " Estimated from this pool's fee totals rather than its distribution history, so treat it as an upper bound."}
            {apy.stakedShareOfMcPct !== null && apy.stakedShareOfMcPct > 0 &&
              ` · ${apy.stakedShareOfMcPct.toFixed(1)}% of the market cap is staked`}
          </div>
        </div>
      )}
      {/* Two different reasons, told apart rather than merged. This block used
          to assert "hasn't earned any trading fees so far" whenever the APY
          was null — including when the estimate was simply missing its price
          input, which is how it came to state that as fact about a pool
          sitting on 35 indexed distributions. A message that names a cause it
          has not checked sends people looking in the wrong place. */}
      {(apy === null || (apy.stakerPct === null && apy.poolPct === null)) && (
        <p className="text-[11px] text-muted">
          {!tokenPriceInWeth
            ? "Reading the pool price… the APY estimate needs it and will appear once it lands."
            : "APY estimate not available yet — this pool hasn’t earned any trading fees so far. It starts earning on the first trade, no distribution needed."}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 text-xs">
        <Stat label="Staked" value={`${formatTokenAmount(staked, decimals)} ${symbol}`} />
        <Stat label="Available to unstake" value={`${formatTokenAmount(free, decimals)} ${symbol}`} />
        <Stat label="Pending WETH" value={formatTokenAmount(pendingWeth, 18)} />
        <Stat label={`Pending ${symbol}`} value={formatTokenAmount(pendingToken, decimals)} />
        <Stat label="Wallet balance" value={`${formatTokenAmount(wallet, decimals)} ${symbol}`} />
      </div>

      <div className="border-t border-line pt-3">
        <div className="flex justify-between items-baseline mb-1">
          <label className="text-xs text-muted">Amount to stake</label>
          <button type="button" className="text-gold-lite hover:text-gold text-xs" onClick={() => setStakeAmountStr(formatUnits(wallet, decimals))}>
            Max wallet
          </button>
        </div>
        <input
          type="text"
          inputMode="decimal"
          value={stakeAmountStr}
          onChange={(e) => setStakeAmountStr(e.target.value)}
          placeholder="0.0"
          className="w-full bg-transparent border border-line rounded px-2 py-1 text-sm font-mono mb-1"
        />
        {exceedsWalletForStake && stakeAmount > 0n && (
          <p className="text-red-400 text-xs mb-2">Exceeds wallet balance ({formatTokenAmount(wallet, decimals)} {symbol}) — staking will fail.</p>
        )}
        {needsApproval ? (
          <Button variant="ghost" onClick={handleApprove} disabled={isApproving || isApproveConfirming}>
            {isApproving || isApproveConfirming ? "Approving…" : "Approve"}
          </Button>
        ) : (
          <Button variant="gold" onClick={handleStake} disabled={stakeAmount === 0n || exceedsWalletForStake || isStaking || isStakeConfirming}>
            {isStaking || isStakeConfirming ? "Staking…" : "Stake"}
          </Button>
        )}
      </div>

      {staked > 0n && (
        <div className="border-t border-line pt-3">
          <div className="flex justify-between items-baseline mb-1">
            <label className="text-xs text-muted">Amount to unstake</label>
            <button type="button" className="text-gold-lite hover:text-gold text-xs" onClick={() => setUnstakeAmountStr(formatUnits(free, decimals))}>
              Max unstake
            </button>
          </div>
          <input
            type="text"
            inputMode="decimal"
            value={unstakeAmountStr}
            onChange={(e) => setUnstakeAmountStr(e.target.value)}
            placeholder="0.0"
            className="w-full bg-transparent border border-line rounded px-2 py-1 text-sm font-mono mb-1"
          />
          {exceedsFreeForUnstake && unstakeAmount > 0n && (
            <p className="text-red-400 text-xs mb-2">Exceeds unstakeable balance ({formatTokenAmount(free, decimals)} {symbol}).</p>
          )}
          <Button variant="ghost" onClick={handleUnstake} disabled={unstakeAmount === 0n || exceedsFreeForUnstake || isUnstaking || isUnstakeConfirming}>
            {isUnstaking || isUnstakeConfirming ? "Unstaking…" : "Unstake"}
          </Button>
        </div>
      )}

      {hasRewards && (
        <div className="border-t border-line pt-3">
          <Button variant="ghost" onClick={handleClaim} disabled={isClaiming || isClaimConfirming}>
            {isClaiming || isClaimConfirming ? "Claiming…" : "Claim rewards"}
          </Button>
          {claimSucceeded && (
            <p className="text-green-lite text-xs mt-2 inline-flex items-center gap-1">
              <Check size={12} /> Rewards claimed
            </p>
          )}
        </div>
      )}

      {hasRewards && (
        <div className="border-t border-line pt-3">
          <div className="flex justify-between items-baseline mb-1">
            <label className="text-xs text-muted">Convert pending WETH reward to bonus {symbol} (10% better than TWAP, 7-day lock)</label>
            <button type="button" className="text-gold-lite hover:text-gold text-xs" onClick={() => setWethAmountStr(formatUnits(maxConvertibleWeth, 18))}>
              Max
            </button>
          </div>
          <p className="text-[11px] text-muted mb-1">Bonus reserve available: {formatTokenAmount(reserve, decimals)} {symbol}</p>
          <input
            type="text"
            inputMode="decimal"
            value={wethAmountStr}
            onChange={(e) => setWethAmountStr(e.target.value)}
            placeholder="0.0"
            className="w-full bg-transparent border border-line rounded px-2 py-1 text-sm font-mono mb-1"
          />
          {exceedsPendingForConvert && wethAmount > 0n && (
            <p className="text-red-400 text-xs mb-2">Exceeds your pending WETH reward ({formatTokenAmount(pendingWeth, 18)}) — this converts reward, not wallet funds.</p>
          )}
          {!exceedsPendingForConvert && exceedsBonusReserve && wethAmount > 0n && (
            <p className="text-red-400 text-xs mb-2">
              Would need {formatTokenAmount(quotedTokens as bigint, decimals)} {symbol}, more than the {formatTokenAmount(reserve, decimals)} {symbol} left in the bonus reserve — lower the amount.
            </p>
          )}
          {quotedTokens !== undefined && wethAmount > 0n && !exceedsPendingForConvert && !exceedsBonusReserve && (
            <p className="text-xs text-muted mb-2">≈ {formatTokenAmount(quotedTokens as bigint, decimals)} {symbol}, locked 7 days</p>
          )}
          <Button
            variant="gold"
            onClick={handleConvert}
            disabled={wethAmount === 0n || exceedsPendingForConvert || exceedsBonusReserve || isConverting || isConvertConfirming}
          >
            {isConverting || isConvertConfirming ? "Converting…" : "Convert"}
          </Button>
        </div>
      )}

      {activeLocks.length > 0 && (
        <div className="border-t border-line pt-3">
          <p className="text-xs text-muted mb-2">Locked bonus conversions</p>
          <div className="space-y-1">
            {activeLocks.map((lock, i) => (
              <div key={i} className="flex justify-between text-xs font-mono">
                <span>{formatTokenAmount(lock.amount, decimals)} {symbol}</span>
                <span className="text-muted">unlocks {new Date(Number(lock.unlockAt) * 1000).toLocaleDateString()}</span>
              </div>
            ))}
          </div>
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
