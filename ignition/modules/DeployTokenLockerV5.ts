import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// V5: every reward withdrawal now pays FEE_BPS, whenever it happens.
//   - new claimRewards(lockId): take accrued staking rewards mid-lock,
//     without unlocking, minus the 10%. Before this, unlock() was the only
//     payout path, so a 12-month lock meant 12 months before touching yield
//     that had already accrued.
//   - collectNFTFees now takes the same 10% instead of 0%, closing an
//     inconsistency where LP trading fees were free while staking rewards
//     were charged.
// Bytecode changed, so a fresh deployment. Still zero-risk to supersede V4:
// getLockCount() was 0 on both networks.
export default buildModule("TokenLockerUpgradeV5", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");
  const tokenLocker = m.contract("TokenLocker", [admin, platformRecipient]);
  return { tokenLocker };
});
