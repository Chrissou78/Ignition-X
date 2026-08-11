import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// V3: mint modes (Ordered / Random / Premint). Unlike V2 — which only
// touched the factory and marketplace and could therefore reuse the
// existing clone implementation — this changes LaunchNFT itself
// (MintMode enum, the lazy Fisher-Yates id pool, premint(), and a new
// `mintMode` argument on initialize), so the implementation has to be
// redeployed. And because initialize()'s signature changed, the factory
// that calls it has to be redeployed in lockstep: an old factory paired
// with the new implementation would call a 6-argument initialize that no
// longer exists.
//
// NFTMarketplace and NFTRevenueDistributor are untouched here — they
// interact with collections purely through ERC-721/ERC-2981, which this
// change doesn't alter, so the already-deployed ones keep working for both
// old and new collections.
//
// Existing collections keep their old implementation and behave exactly as
// before (ordered ids, no premint) — clones are bound to the implementation
// they were created against, so nothing already minted is affected.
export default buildModule("HoodXchangeNFTUpgradeV3", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const nftImplementation = m.contract("LaunchNFT", []);
  const nftFactory = m.contract("LaunchNFTFactory", [nftImplementation, admin, platformRecipient]);

  return { nftImplementation, nftFactory };
});
