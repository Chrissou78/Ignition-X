// Mainnet cutover, steps 1-2 ONLY. Deliberately stops before the one-way door.
//
// Deploying these two contracts changes nothing that is live: the new factory
// cannot register a position until it owns FeeLocker, and it does not own it
// until the outgoing factory offers ownership and this one accepts. Until then
// the deployed pair is inert, and abandoning it costs only the gas already
// spent.
//
// What that buys is the one check the testnet rehearsal could not make. There,
// the "outgoing" factory ran the NEW bytecode, so the fallback was reading a
// function this same source defines. Here it must read the REAL deployed
// factory, whose stakingPoolOf is a public-mapping getter compiled months ago.
// The ABI is identical either way, but "should be" is not "is", and the answer
// is worth having before ownership moves rather than after.
//
// Usage: npx hardhat run scripts/creatorFeeMainnetDeploy.ts --network robinhood
import { network } from "hardhat";

const CURRENT_FACTORY = "0xD5F6c6Ab9B74Ef7211B683904FE85BF1f69C3d9A";
const FEE_LOCKER = "0x38719AEe4C5F127ED8761790911a75d67049561E";
const UNISWAP_FACTORY = "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA";
const POSITION_MANAGER = "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3";
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const SWAP_ROUTER = "0xCaf681a66D020601342297493863E78C959E5cb2";
const PLATFORM_RECIPIENT = "0x72388d2b7ABaC743107a3251C6652B9d49C215C4";

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();

const before = await ethers.provider.getBalance(signer.address);
console.log("signer: ", signer.address);
console.log("balance:", ethers.formatEther(before), "ETH\n");

const oldFactory = await ethers.getContractAt("LaunchFactory", CURRENT_FACTORY, signer);
if ((await oldFactory.owner()).toLowerCase() !== signer.address.toLowerCase()) {
  throw new Error("signer does not own the current factory — the handover could not be completed");
}

console.log("[1] StakingPoolFactory (adds deployCreatorVault)");
const spf = await (await ethers.getContractFactory("StakingPoolFactory")).deploy();
await spf.waitForDeployment();
const spfAddr = await spf.getAddress();
console.log("    ", spfAddr);

console.log("\n[2] LaunchFactory, adopting the live locker");
const factory = await (await ethers.getContractFactory("LaunchFactory")).deploy(
  UNISWAP_FACTORY,
  POSITION_MANAGER,
  WETH,
  signer.address, // admin
  PLATFORM_RECIPIENT,
  SWAP_ROUTER,
  spfAddr,
  FEE_LOCKER, // adopt, do not deploy a new one
  CURRENT_FACTORY, // fall back to this for stakingPoolOf
  // Clears every id the adopted locker already uses. Position 0 IS in use on
  // mainnet, so starting at zero would overwrite a live position rather than
  // fail — found by simulating a launch after the first cutover attempt.
  await oldFactory.nextPositionId()
);
await factory.waitForDeployment();
const newAddr = await factory.getAddress();
console.log("    ", newAddr);

console.log("\n    feeLocker adopted:", await factory.feeLocker());
console.log("    previousFactory:  ", await factory.previousFactory());
if ((await factory.feeLocker()).toLowerCase() !== FEE_LOCKER.toLowerCase()) {
  throw new Error("the new factory did not adopt the live locker — do NOT proceed");
}

// ---------------------------------------------------------------------------
console.log("\n[3] fallback against REAL production launches (read-only)");
const locker = await ethers.getContractAt("FeeLocker", FEE_LOCKER, signer);
const nextId = await oldFactory.nextPositionId();

let checked = 0;
let mismatched = 0;
for (let id = 1n; id < nextId + 1n; id++) {
  const pos = await locker.positions(id);
  if (!pos.exists) continue;
  const viaOld = await oldFactory.stakingPoolOf(pos.projectToken);
  const viaNew = await factory.stakingPoolOf(pos.projectToken);
  const good = viaNew.toLowerCase() === viaOld.toLowerCase() && viaNew !== ethers.ZeroAddress;
  checked++;
  if (!good) mismatched++;
  console.log(`    #${id} ${good ? "OK  " : "FAIL"} ${pos.projectToken} -> ${viaNew}`);
}

const spent = before - (await ethers.provider.getBalance(signer.address));
console.log(`\n    ${checked} checked, ${mismatched} mismatched`);
console.log("    gas spent:", ethers.formatEther(spent), "ETH");

if (mismatched > 0) {
  console.log("\nSTOP. The fallback does not resolve every live launch. Handing the locker");
  console.log("over now would leave those tokens reporting no staking pool.");
  process.exitCode = 1;
} else {
  console.log("\nSafe so far. NOTHING live has changed yet — the locker is still owned by");
  console.log(`${CURRENT_FACTORY}`);
  console.log("\nThe remaining two steps are the irreversible ones. After them the OLD");
  console.log("factory can never launch again:");
  console.log(`  oldFactory.transferFeeLockerOwnership("${newAddr}")`);
  console.log(`  newFactory.acceptFeeLockerOwnership()`);
  console.log("\nAddresses to put in frontend/config/chains.ts and indexer/src/config/chains.ts:");
  console.log(`  factoryAddress: "${newAddr}"`);
  console.log(`  (stakingPoolFactory ${spfAddr}, feeLocker unchanged at ${FEE_LOCKER})`);
}
