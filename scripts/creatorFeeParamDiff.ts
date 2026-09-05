// Read-only: every owner-tunable parameter, old factory vs new.
//
// The new factory's values come from the SOURCE defaults, not from the factory
// it replaces. Anything that was tuned on the live one — the bonding-curve tick
// bounds most of all, which setBondingCurveTicks exists precisely to adjust —
// silently reverts to whatever the file says. That would not fail; it would
// just quietly launch the next token on a different curve.
//
// Usage: npx hardhat run scripts/creatorFeeParamDiff.ts --network robinhood
import { network } from "hardhat";

const OLD = process.env.OLD_FACTORY ?? "0xD5F6c6Ab9B74Ef7211B683904FE85BF1f69C3d9A";
const NEW = process.env.NEW_FACTORY ?? "0x07cb4c21f9b8A3CfEb02B9FbadfbdC7a1C9Be006";

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();

const oldF = await ethers.getContractAt("LaunchFactory", OLD, signer);
const newF = await ethers.getContractAt("LaunchFactory", NEW, signer);

const FIELDS = [
  "launchFee",
  "launchCooldown",
  "minWalletBalance",
  "TICK_LOWER_BELOW",
  "TICK_UPPER_BELOW",
  "TICK_LOWER_ABOVE",
  "TICK_UPPER_ABOVE",
] as const;

console.log("old:", OLD);
console.log("new:", NEW, "\n");
console.log("field                 old                     new                     ");
console.log("--------------------- ----------------------- ------------------------");

let drift = 0;
for (const f of FIELDS) {
  const a = String(await (oldF as any)[f]());
  const b = String(await (newF as any)[f]());
  const same = a === b;
  if (!same) drift++;
  console.log(`${f.padEnd(21)} ${a.padEnd(23)} ${b.padEnd(23)} ${same ? "" : "<-- DIFFERS"}`);
}

console.log("");
if (drift === 0) {
  console.log("No drift. The new factory launches on identical terms.");
} else {
  console.log(`${drift} parameter(s) differ. Set them on the new factory before it takes over,`);
  console.log("or the next launch runs on different terms than the last one did.");
  process.exitCode = 1;
}
