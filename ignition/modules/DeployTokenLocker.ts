import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Separate module — TokenLocker has no dependency on LaunchFactory/
// FeeLocker/StakingPoolFactory (it takes a staking pool address per-lock
// from the caller instead, see the contract's own doc comment on why),
// so it doesn't belong folded into any of the existing deploy trees.
export default buildModule("HoodXchangeTokenLockerDeploy", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const tokenLocker = m.contract("TokenLocker", [admin, platformRecipient]);

  return { tokenLocker };
});
