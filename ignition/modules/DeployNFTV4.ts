import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// V4: same feature set as V3 (mint modes), redeployed only because the
// documented gas caveat added to LaunchNFT._drawRandomId changes the source
// hash baked into the contract metadata — leaving V3's already-deployed
// bytecode unverifiable against the committed source. Behaviour is
// byte-for-byte identical apart from that metadata hash; V3's addresses are
// simply abandoned rather than kept around as a second, near-identical
// factory nobody should use.
//
// The factory rides along for the same reason as V3: it hardcodes the
// implementation address it clones, so a new implementation needs a new
// factory pointed at it.
export default buildModule("HoodXchangeNFTUpgradeV4", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const nftImplementation = m.contract("LaunchNFT", []);
  const nftFactory = m.contract("LaunchNFTFactory", [nftImplementation, admin, platformRecipient]);

  return { nftImplementation, nftFactory };
});
