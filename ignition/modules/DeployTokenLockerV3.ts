import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// V3: security-audit hardening on top of V2's LP-NFT locking + flat fee —
// lock() now records the ACTUAL amount received (not the requested amount),
// closing a fee-on-transfer/deflationary-token principal-accounting
// mismatch that could otherwise leave a later unlock() unable to pay out
// in full; _harvest()'s two external calls into the staking pool are now
// try/catch-wrapped so a misbehaving pool can never block unlock() from
// returning principal. Also corrects platformRecipient to the real
// platform fee wallet (0x72388d2b7A...) rather than the admin/deployer
// wallet V1/V2 used. Bytecode changed again, so — same reasoning as V2
// superseding V1 — this is a fresh deployment under its own module id.
export default buildModule("TokenLockerUpgradeV3", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const tokenLocker = m.contract("TokenLocker", [admin, platformRecipient]);

  return { tokenLocker };
});
