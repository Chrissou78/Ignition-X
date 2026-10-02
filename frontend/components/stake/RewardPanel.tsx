// frontend/components/stake/RewardPanel.tsx — picks which reward UI a launch
// gets.
//
// A launch's LP fees go to exactly one of two places, chosen at creation:
// a StakingPool, or a CreatorFeeVault. LaunchFactory writes one mapping or the
// other and never both, so the lookup is the whole decision — there is no
// third state to design for beyond "still loading".
//
// Exists so callers render one component instead of repeating the branch. The
// stake page had two StakingPanel call sites, the token page has its own, and
// every one of them would otherwise have to know about both modes.
"use client";

import { useQuery } from "@tanstack/react-query";
import { StakingPanel } from "./StakingPanel";
import { CreatorFeePanel, useCreatorFeeVault } from "./CreatorFeePanel";
import { LegacyVaultNote } from "./LegacyVaultNote";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { Skeleton } from "@/components/ui/Skeleton";
import { chooseRewardPanel, useLiveRewardTarget } from "@/hooks/useLiveRewardTarget";

export function RewardPanel({
  chain,
  launchId,
  tokenAddress,
  symbol,
  decimals = 18,
  ctoAt,
  positionId,
  onChange,
}: {
  chain: ChainUiConfig;
  launchId: number | string;
  tokenAddress: `0x${string}`;
  symbol: string;
  decimals?: number;
  /** The launch's cto_at when the caller has it (the created-projects list does). */
  ctoAt?: string | null;
  /** The launch's FeeLocker position id, when the caller has it. Rows that
   *  come from an RPC without it (the "invested" list) get it looked up below. */
  positionId?: number | string | null;
  onChange?: () => void;
}) {
  const vault = useCreatorFeeVault(chain, tokenAddress);

  const needsLookup = positionId === undefined || positionId === null;
  const { data: launchRow, isLoading: lookupLoading } = useQuery({
    queryKey: ["launchPositionCto", launchId],
    enabled: needsLookup,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await supabase.from("launches").select("position_id, cto_at").eq("id", launchId).maybeSingle();
      return data as { position_id: string | number | null; cto_at: string | null } | null;
    },
  });
  const effectivePosition = needsLookup ? launchRow?.position_id : positionId;
  const effectiveCtoAt = ctoAt ?? launchRow?.cto_at ?? null;

  // The vault mapping never goes away, so "has a vault" is not "pays the
  // creator": the position's live target decides (see useLiveRewardTarget).
  const live = useLiveRewardTarget(chain, tokenAddress, effectivePosition);

  // The lookup's own load is part of the gate: until it returns there is no
  // position (and no cto_at) to decide with, which would read as "unknown".
  const choice = chooseRewardPanel({
    vault,
    mode: live.mode,
    loading: live.loading,
    vaultLoading: live.vaultLoading,
    ctoAt: effectiveCtoAt,
    pending: needsLookup && lookupLoading,
  });

  if (choice === "pending") return <Skeleton className="mt-3 h-24 w-full rounded-panel" />;

  if (choice === "creator" && vault) {
    return (
      <CreatorFeePanel chain={chain} vault={vault} symbol={symbol} decimals={decimals} ctoAt={effectiveCtoAt} onChange={onChange} />
    );
  }

  // No vault means staking, including while the read is still in flight —
  // StakingPanel has its own loading state and already renders "no staking
  // pool exists" when there genuinely isn't one, so a creator-fee launch
  // degrades to an accurate message rather than a wrong one if this read
  // fails outright.
  return (
    <>
      <StakingPanel
        chain={chain}
        launchId={launchId}
        tokenAddress={tokenAddress}
        symbol={symbol}
        decimals={decimals}
        onChange={onChange}
      />
      {vault && <LegacyVaultNote chain={chain} vault={vault} symbol={symbol} decimals={decimals} ctoAt={effectiveCtoAt} />}
    </>
  );
}
