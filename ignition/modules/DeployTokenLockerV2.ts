import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// V2: TokenLocker gained LP-position-NFT locking (lockNFT/unlockNFT/
// collectNFTFees) and a flat 0.001 ETH per-lock fee — both are bytecode
// changes, so this needs a fresh deployment rather than reusing
// HoodXchangeTokenLockerDeploy's journal entry. Same naming convention as
// StakingUpgrade superseding HoodXchangeDeploy's LaunchFactory/
// StakingPoolFactory for the same reason (new bytecode, same chain
// journal, distinct module id so the old entries are left alone).
export default buildModule("TokenLockerUpgradeV2", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const tokenLocker = m.contract("TokenLocker", [admin, platformRecipient]);

  return { tokenLocker };
});
