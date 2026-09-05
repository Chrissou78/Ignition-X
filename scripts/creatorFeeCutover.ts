// Mainnet cutover, steps 3-4. THE IRREVERSIBLE PART.
//
// After this the outgoing factory can never register a position again, so it
// can never launch again. Run only once every check in creatorFeeMainnetDeploy
// has passed.
//
// The two calls MUST both land. FeeLocker is Ownable2Step: the offer alone
// leaves the locker owned by a factory that is about to be retired, with the
// incoming one unable to register anything. Running out of gas between them is
// therefore the one failure mode worth engineering against, which is why both
// are estimated and the balance checked before either is sent.
//
// Usage: npx hardhat run scripts/creatorFeeCutover.ts --network robinhood
import { network } from "hardhat";

const OLD = process.env.OLD_FACTORY ?? "0xD5F6c6Ab9B74Ef7211B683904FE85BF1f69C3d9A";
const NEW = process.env.NEW_FACTORY ?? "0x07cb4c21f9b8A3CfEb02B9FbadfbdC7a1C9Be006";

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();

const oldF = await ethers.getContractAt("LaunchFactory", OLD, signer);
const newF = await ethers.getContractAt("LaunchFactory", NEW, signer);
const lockerAddr = await newF.feeLocker();
const locker = await ethers.getContractAt("FeeLocker", lockerAddr, signer);

console.log("old factory:", OLD);
console.log("new factory:", NEW);
console.log("feeLocker:  ", lockerAddr);
console.log("owner now:  ", await locker.owner());

if ((await oldF.feeLocker()).toLowerCase() !== lockerAddr.toLowerCase()) {
  throw new Error("the two factories do not share a locker — wrong addresses");
}

// --- gas headroom for BOTH, before sending either ---------------------------
const fee = await ethers.provider.getFeeData();
const gasPrice = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
const gasTransfer = await oldF.transferFeeLockerOwnership.estimateGas(NEW);
// acceptFeeLockerOwnership cannot be estimated before the offer exists, so it
// is bounded generously rather than measured — it is a single SSTORE plus an
// event, nowhere near this.
const gasAcceptAssumed = 120_000n;
const needed = (gasTransfer + gasAcceptAssumed) * gasPrice * 2n; // 2x margin
const balance = await ethers.provider.getBalance(signer.address);

console.log("\ngas price:      ", ethers.formatUnits(gasPrice, "gwei"), "gwei");
console.log("transfer gas:   ", gasTransfer.toString());
console.log("needed (2x):    ", ethers.formatEther(needed), "ETH");
console.log("balance:        ", ethers.formatEther(balance), "ETH");

if (balance < needed) {
  console.log("\nSTOP. Not enough headroom to guarantee BOTH transactions land.");
  console.log("Stopping between them would leave the locker offered but unaccepted,");
  console.log("with neither factory able to launch. Top up and re-run.");
  process.exitCode = 1;
  throw new Error("insufficient balance for a safe cutover");
}

// --- step 3 -----------------------------------------------------------------
console.log("\n[3] offering FeeLocker ownership to the new factory");
let tx = await oldF.transferFeeLockerOwnership(NEW);
console.log("    tx:", tx.hash);
await tx.wait();
console.log("    owner:", await locker.owner(), "pending:", await locker.pendingOwner());

// --- step 4 -----------------------------------------------------------------
console.log("\n[4] accepting it");
tx = await newF.acceptFeeLockerOwnership();
console.log("    tx:", tx.hash);
await tx.wait();

const finalOwner = await locker.owner();
console.log("    owner:", finalOwner);

if (finalOwner.toLowerCase() !== NEW.toLowerCase()) {
  console.log("\nTHE HANDOVER DID NOT COMPLETE. Launching is down until it does.");
  console.log(`Retry: newFactory.acceptFeeLockerOwnership() on ${NEW}`);
  process.exitCode = 1;
} else {
  console.log("\nCutover complete. The new factory owns the locker and can register positions.");
  console.log("Existing positions and staking pools are untouched — the locker never moved.");
  console.log("\nNow update factoryAddress in BOTH configs to:");
  console.log(`  ${NEW}`);
}
