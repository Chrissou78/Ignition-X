import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Separate module from HoodXchangeDeploy (not folded into it) — the NFT
// launchpad is an independent contract tree with no dependency on
// LaunchFactory/FeeLocker/StakingPoolFactory, and keeping it in its own
// Ignition module means its own deployment journal/addresses file doesn't
// collide with or need to re-run alongside the existing token-launchpad
// deploy history.
export default buildModule("HoodXchangeNFTDeploy", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  // The one LaunchNFT logic contract every collection clones — deployed
  // plain (not itself a clone), its own constructor immediately disables
  // direct initialization (see LaunchNFT.sol's _disableInitializers()).
  const nftImplementation = m.contract("LaunchNFT", []);

  const nftFactory = m.contract("LaunchNFTFactory", [nftImplementation, admin, platformRecipient]);

  const nftMarketplace = m.contract("NFTMarketplace", [admin, platformRecipient]);

  return { nftImplementation, nftFactory, nftMarketplace };
});
