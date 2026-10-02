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

import { StakingPanel } from "./StakingPanel";
import { CreatorFeePanel, useCreatorFeeVault } from "./CreatorFeePanel";
import { ChainUiConfig } from "@/config/chains";

export function RewardPanel({
  chain,
  launchId,
  tokenAddress,
  symbol,
  decimals = 18,
  ctoAt,
  onChange,
}: {
  chain: ChainUiConfig;
  launchId: number | string;
  tokenAddress: `0x${string}`;
  symbol: string;
  decimals?: number;
  /** The launch's cto_at when the caller has it (the created-projects list does). */
  ctoAt?: string | null;
  onChange?: () => void;
}) {
  const vault = useCreatorFeeVault(chain, tokenAddress);

  if (vault) {
    return (
      <CreatorFeePanel chain={chain} vault={vault} symbol={symbol} decimals={decimals} ctoAt={ctoAt} onChange={onChange} />
    );
  }

  // No vault means staking, including while the read is still in flight —
  // StakingPanel has its own loading state and already renders "no staking
  // pool exists" when there genuinely isn't one, so a creator-fee launch
  // degrades to an accurate message rather than a wrong one if this read
  // fails outright.
  return (
    <StakingPanel
      chain={chain}
      launchId={launchId}
      tokenAddress={tokenAddress}
      symbol={symbol}
      decimals={decimals}
      onChange={onChange}
    />
  );
}
