import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// V2: security/functional audit fixes on LaunchNFTFactory and
// NFTMarketplace (see contracts/ comments on createCollection's fee
// forwarding, receiveMintProceeds' collection-registration check, and
// cancelListing's current-owner allowance) — both changed bytecode, so
// both need a fresh deployment, same reasoning as TokenLocker's
// V1->V2->V3 module pattern. The LaunchNFT clone IMPLEMENTATION is
// untouched (no changes to LaunchNFT.sol itself), so it's reused as-is
// rather than redeployed — passed in as a parameter instead of
// `m.contract(...)`'d fresh, since Ignition has no clean way to just
// "reference an existing deployed contract's address" from a prior
// module without redeploying it.
export default buildModule("HoodXchangeNFTUpgradeV2", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");
  const nftImplementation = m.getParameter("nftImplementation");

  const nftFactory = m.contract("LaunchNFTFactory", [nftImplementation, admin, platformRecipient]);
  const nftMarketplace = m.contract("NFTMarketplace", [admin, platformRecipient]);

  return { nftFactory, nftMarketplace };
});
