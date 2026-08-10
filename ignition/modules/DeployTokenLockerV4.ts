import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// V4: adds vesting schedules — lockVesting() creates N equal tranches in one
// transaction for one flat LOCK_FEE, each tranche an ordinary lock underneath
// (so the per-token reward checkpoint accounting is untouched, and a later
// tranche legitimately earns more yield for staying staked longer). Bytecode
// changed, so a fresh deployment, same convention as V2/V3. Safe to
// supersede V3 outright: getLockCount() was 0 on BOTH networks at the time
// of this deploy, so no user funds were ever held by V1-V3.
export default buildModule("TokenLockerUpgradeV4", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const tokenLocker = m.contract("TokenLocker", [admin, platformRecipient]);

  return { tokenLocker };
});
