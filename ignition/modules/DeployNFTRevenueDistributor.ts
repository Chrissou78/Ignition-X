import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Separate module — NFTRevenueDistributor has no dependency on
// LaunchNFTFactory/NFTMarketplace (it takes a collection address per
// distribution and just reads its public totalMinted()), so it doesn't
// belong folded into DeployNFTV2. Same "each independent contract tree
// gets its own module" convention as every other deploy this session.
export default buildModule("HoodXchangeNFTRevenueDistributorDeploy", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const nftRevenueDistributor = m.contract("NFTRevenueDistributor", [admin, platformRecipient]);

  return { nftRevenueDistributor };
});
