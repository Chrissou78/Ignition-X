import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Separate module from HoodXchangeDeploy/HoodXchangeNFTDeploy (same
// reasoning as the NFT launchpad's own module) — an independent contract
// tree, its own deployment journal.
export default buildModule("HoodXchangeMusicRWADeploy", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");
  // Placeholder — the real backend signer key (KYC_VERIFIER_SIGNER_KEY)
  // should be generated separately and set via KYCVerifier.setTrustedSigner
  // once ready; deploying with the admin address as a stand-in avoids
  // blocking this deploy on a secret this module shouldn't be the one
  // generating.
  const trustedSigner = m.getParameter("trustedSigner");
  // Only present on testnet params — mainnet already has a real USDG
  // (see frontend/config/chains.ts's usdgAddress) and shouldn't deploy a
  // mock alongside it.
  const deployMockUsdg = m.getParameter("deployMockUsdg", false);

  const mockUsdg = deployMockUsdg ? m.contract("MockERC20", ["USDG", "USDG"], { id: "MockUsdg" }) : undefined;
  const usdg = mockUsdg ?? m.getParameter("usdgAddress");

  const kycVerifier = m.contract("KYCVerifier", [admin, trustedSigner, platformRecipient]);

  const tokenFactory = m.contract("RevenueShareTokenFactory", []);
  const saleFactory = m.contract("MusicRevenueSaleFactory", []);
  const distributorFactory = m.contract("DividendDistributorFactory", []);

  const musicCampaignFactory = m.contract("MusicCampaignFactory", [
    kycVerifier,
    usdg,
    admin,
    platformRecipient,
    tokenFactory,
    saleFactory,
    distributorFactory,
  ]);

  return { mockUsdg, kycVerifier, tokenFactory, saleFactory, distributorFactory, musicCampaignFactory };
});
