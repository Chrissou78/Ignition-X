"use client";

import { useAccount } from "wagmi";
import type { LaunchRow } from "@/lib/api";
import type { ChainUiConfig } from "@/config/chains";
import { chooseV2RewardPanels } from "@/lib/rewardPanel";
import { useV2Staking } from "@/hooks/v2/useV2Staking";
import { V2StakingPanel } from "@/components/v2/V2StakingPanel";
import { V2ClaimPanel } from "@/components/v2/V2ClaimPanel";
import { V2DistributeBox } from "@/components/v2/V2DistributeBox";

const NOBODY = "0x0000000000000000000000000000000000000000";

/// Everything a V2 launch shows for its fees, in one place so the token page and the stake page render the same
/// thing: the staking panel when a share goes to Stakers, the claim panel to the wallet that holds the creator
/// vault when a share goes to the Creator, and the Distribute box for everyone. Which panels appear is decided by
/// chooseV2RewardPanels from the row's own destinations. This is the only reward UI a V2 row is given; none of
/// V1's reward components or hooks run for it.
export function V2RewardPanels({ row, chain, onChange }: { row: LaunchRow; chain: ChainUiConfig; onChange?: () => void }) {
  const { address } = useAccount();
  const { vaultCreator, vaultClaimable, waiting } = useV2Staking(row, chain.chainId);
  // The creator can hand the vault on, so the on-chain holder decides, not the indexed creator. Until that read
  // lands nobody is the holder, so the original creator does not see a claim panel for a moment and lose it.
  const hasVault = !!row.creator_vault_address && row.creator_vault_address.toLowerCase() !== NOBODY;
  // After a community takeover no destination names the Creator any more, but fees booked to it before the takeover
  // sit in the vault or in the escrow's ledger and are still the holder's to claim, so the holder keeps the claim
  // panel for as long as there is anything there (V1 does the same with LegacyVaultNote).
  const creatorFunds = (vaultClaimable ?? 0n) > 0n || (waiting?.creator ?? 0n) > 0n;
  const panels = chooseV2RewardPanels({ row, wallet: address, vaultCreator: vaultCreator ?? (hasVault ? NOBODY : undefined), creatorFunds });

  return (
    <>
      {panels.includes("v2-staking") && <V2StakingPanel row={row} chain={chain} onChange={onChange} />}
      {panels.includes("v2-creator") && <V2ClaimPanel row={row} chain={chain} />}
      <V2DistributeBox row={row} chain={chain} />
    </>
  );
}
