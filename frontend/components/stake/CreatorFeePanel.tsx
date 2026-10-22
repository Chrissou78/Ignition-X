// frontend/components/stake/CreatorFeePanel.tsx — the counterpart to
// StakingPanel for a launch that chose creator fees.
//
// Shown when launchFactory.creatorFeeVaultOf(token) is non-zero. The two are
// mutually exclusive by construction: LaunchFactory writes one mapping or the
// other, never both, so stakingPoolOf stays zero here and StakingPanel keeps
// deciding "is there staking" off that single read.
"use client";

import { useAccount, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { parseUnits, zeroAddress } from "viem";
import { creatorFeeVaultAbi, launchFactoryAbi, feeLockerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { formatTokenAmount } from "@/lib/format";
import { usePoolAccruedFees } from "@/hooks/usePoolAccruedFees";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-muted font-bold">{label}</div>
      <div className="font-mono text-cream">{value}</div>
    </div>
  );
}

/** Non-null only for a creator-fee launch — callers use it to pick which panel
 *  to render without duplicating the lookup. */
export function useCreatorFeeVault(chain: ChainUiConfig, tokenAddress: `0x${string}` | undefined) {
  const { data } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "creatorFeeVaultOf",
    args: tokenAddress ? [tokenAddress] : undefined,
    chainId: chain.chainId,
    query: { enabled: Boolean(tokenAddress) },
  });
  const vault = data as `0x${string}` | undefined;
  return vault && vault !== zeroAddress ? vault : undefined;
}

export function CreatorFeePanel({
  chain,
  vault,
  symbol,
  decimals = 18,
  nftTokenId,
  positionId,
  projectTokenIsToken0,
  ctoAt,
  onChange,
}: {
  chain: ChainUiConfig;
  vault: `0x${string}`;
  symbol: string;
  decimals?: number;
  /** Enables the "earned, not yet collected" row. Without these the panel
   *  can only show what has been swept INTO the vault, which reads as zero
   *  on a launch that is earning fine — the LP holds them until something
   *  triggers a collection, and on a creator-fee launch nothing does
   *  automatically (a StakingPool would auto-harvest on stake/unstake).
   *  Showing only the banked figure is how a working launch looks broken. */
  nftTokenId?: bigint | number | string;
  /** FeeLocker position id — the one collectAndDistribute takes, and a
   *  different number from nftTokenId above. Enables the permissionless
   *  collect button, which used to live on ClaimFeesPanel; that panel is
   *  no longer rendered for creator-fee launches, so the capability moves
   *  here rather than disappearing. */
  positionId?: bigint | number | string;
  projectTokenIsToken0?: boolean;
  /** Set when the community took this project over. The vault's banked fees
   *  are still the creator's on-chain, so the claim UI stays; only the story
   *  above it changes. */
  ctoAt?: string | null;
  onChange?: () => void;
}) {
  const { address } = useAccount();

  // Written out rather than looped through a helper: wrapping useReadContract
  // in a local function is a rules-of-hooks violation even when the call order
  // happens to be stable, and it only stays stable by accident.
  const base = { address: vault, abi: creatorFeeVaultAbi, chainId: chain.chainId, query: { refetchInterval: 30_000 } } as const;

  const { data: creator } = useReadContract({ ...base, functionName: "creator" });
  const { data: claimFeeBps } = useReadContract({ ...base, functionName: "claimFeeBps" });
  const { data: wethClaimed } = useReadContract({ ...base, functionName: "wethClaimedLifetime" });
  const { data: tokenClaimed } = useReadContract({ ...base, functionName: "tokenClaimedLifetime" });

  const { data: preview, refetch: refetchPreview } = useReadContract({
    address: vault,
    abi: creatorFeeVaultAbi,
    functionName: "previewClaim",
    chainId: chain.chainId,
    query: { refetchInterval: 30_000 },
  });

  const [wethToCreator, tokenToCreator, wethFee, tokenFee] =
    (preview as readonly [bigint, bigint, bigint, bigint] | undefined) ?? [0n, 0n, 0n, 0n];

  const isCreator = Boolean(address && creator && address.toLowerCase() === creator.toLowerCase());
  const hasClaimable = wethToCreator > 0n || tokenToCreator > 0n;

  // Fees sitting in the Uniswap position, already earned, not yet swept.
  // Same read the staking APY uses; the *ToStakingShare fields are the
  // portion that reaches the reward target, which for this launch is here.
  // The UNISWAP NFT id — see the note on usePoolAccruedFees's argument.
  // String()d because it takes string | number and callers hold a bigint.
  const accrued = usePoolAccruedFees(
    chain,
    nftTokenId !== undefined ? String(nftTokenId) : undefined,
    projectTokenIsToken0,
    decimals
  );
  const uncollected = accrued.loaded && (accrued.wethToStakingShare > 0 || accrued.tokenToStakingShare > 0);

  // Back to a bigint so these go through formatTokenAmount like every other
  // figure in the panel. toLocaleString here followed the BROWSER locale,
  // so a French visitor got "14 247,6804" sitting next to "0.008574" — two
  // different decimal separators inside one row. formatTokenAmount pins the
  // locale for grouping and always uses a dot.
  const toRaw = (value: number, unitDecimals: number) => {
    try {
      return parseUnits(value.toFixed(unitDecimals), unitDecimals);
    } catch {
      return 0n;
    }
  };

  const { writeContract, data: hash, isPending, error: writeError, reset } = useWriteContractOnChain();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({
    hash,
    query: { enabled: !!hash },
  });
  if (isSuccess) {
    refetchPreview();
    onChange?.();
    reset();
  }

  const feePct = claimFeeBps !== undefined ? (Number(claimFeeBps) / 100).toFixed(claimFeeBps % 100 === 0 ? 0 : 2) : null;

  return (
    <Panel className="mt-3 space-y-4">
      {ctoAt && (
        <div className="border border-gold/40 bg-gold/[0.06] rounded-lg px-3 py-2">
          <p className="text-[11px] text-gold-lite leading-relaxed">
            Community takeover on {new Date(ctoAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}:
            fees now go to stakers. Fees already collected into the creator&rsquo;s vault before the takeover remain claimable by them.
          </p>
        </div>
      )}

      {/* After a takeover the explainer below would contradict the note above
          (it says this launch pays the creator and has no staking), so it is
          left out; the figures and the claim button underneath are still the
          creator's banked fees. */}
      {!ctoAt && (
      <div className="border border-gold/40 bg-gold/[0.06] rounded-lg px-3 py-2 space-y-1">
        <div className="text-[10px] uppercase tracking-wide text-gold-lite font-bold">Creator fees</div>
        <p className="text-[10px] text-muted leading-relaxed">
          This launch pays its LP fees to the creator rather than to a staking pool. There is
          no staking and no staker rewards for {symbol}.
        </p>
        {/* Stated because "creator fees" reads as 100% of trading fees, and it
            is not: FeeLocker's split runs first and is unchanged. */}
        <p className="text-[10px] text-muted leading-relaxed">
          Half the {symbol} side is still burned and half the WETH side still goes to the
          platform, exactly as on a staking launch. What is left accrues here
          {feePct ? `, and the platform takes ${feePct}% of it when you claim` : ""}.
        </p>
      </div>
      )}

      <div className="grid grid-cols-2 gap-3 text-xs">
        <Stat label="Claimable WETH" value={formatTokenAmount(wethToCreator, 18)} />
        <Stat label={`Claimable ${symbol}`} value={formatTokenAmount(tokenToCreator, decimals)} />
        <Stat label="Platform fee (WETH)" value={formatTokenAmount(wethFee, 18)} />
        <Stat label={`Platform fee (${symbol})`} value={formatTokenAmount(tokenFee, decimals)} />
        <Stat label="Claimed to date (WETH)" value={formatTokenAmount(wethClaimed ?? 0n, 18)} />
        <Stat label={`Claimed to date (${symbol})`} value={formatTokenAmount(tokenClaimed ?? 0n, decimals)} />
      </div>

      {uncollected && (
        <div className="border-t border-line pt-3">
          <div className="text-[10px] uppercase tracking-wide text-muted font-bold mb-1">
            Earned, not yet collected
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <Stat label="WETH" value={formatTokenAmount(toRaw(accrued.wethToStakingShare, 18), 18, 6)} />
            <Stat label={symbol} value={formatTokenAmount(toRaw(accrued.tokenToStakingShare, decimals), decimals)} />
          </div>
          <p className="text-[10px] text-muted leading-relaxed mt-1.5">
            Still in the liquidity position. Claiming sweeps it in first, so this is
            included in what you receive — you do not need to collect it separately.
          </p>
        </div>
      )}

      <div className="border-t border-line pt-3 space-y-2">
        {/* Enabled on uncollected fees too: claim() sweeps the position before
            paying out, so there is something to claim even when the banked
            figure is zero. Disabling on `hasClaimable` alone left the creator
            staring at a dead button while they were owed money. */}
        <Button
          variant="gold"
          disabled={!isCreator || (!hasClaimable && !uncollected) || isPending || isConfirming}
          onClick={() =>
            writeContract({ address: vault, abi: creatorFeeVaultAbi, functionName: "claim", chainId: chain.chainId })
          }
        >
          {isPending || isConfirming ? "Claiming…" : "Claim fees"}
        </Button>

        {!address && <p className="text-[11px] text-muted">Connect the creator wallet to claim.</p>}
        {address && !isCreator && creator && (
          <p className="text-[11px] text-muted">
            Only the creator wallet can claim these fees
            <span className="font-mono"> ({creator.slice(0, 6)}…{creator.slice(-4)})</span>.
          </p>
        )}
        {/* Claimable can read zero while fees sit uncollected in the LP
            position — claim() sweeps it first, so this is about what is
            currently visible, not what is owed. */}
        {isCreator && !hasClaimable && uncollected && (
          <p className="text-[11px] text-muted">
            Nothing banked yet, but there are fees earned in the pool above — claiming
            collects and pays them out in one transaction.
          </p>
        )}
        {isCreator && !hasClaimable && !uncollected && (
          <p className="text-[11px] text-muted">
            Nothing earned yet. Fees accrue as {symbol} is traded.
          </p>
        )}
        {writeError && (
          <p className="text-[11px] text-red-400">
            {(writeError as any)?.shortMessage ?? "Transaction failed"}
          </p>
        )}

        {/* Anyone can trigger this — collectAndDistribute is permissionless and
            pays the caller nothing. It only moves fees from the pool into this
            vault, so a holder can keep the figures current without the creator,
            and the creator does not need it before claiming (claim sweeps). */}
        {positionId !== undefined && uncollected && !isCreator && (
          <button
            type="button"
            disabled={isPending || isConfirming}
            onClick={() =>
              writeContract({
                address: chain.feeLockerAddress,
                abi: feeLockerAbi,
                functionName: "collectAndDistribute",
                args: [BigInt(positionId)],
                chainId: chain.chainId,
              })
            }
            className="text-[11px] text-muted hover:text-cream underline disabled:opacity-40"
          >
            Collect fees into the vault now
          </button>
        )}
      </div>
    </Panel>
  );
}
