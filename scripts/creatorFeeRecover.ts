// Recovery: replace the factory that owns the locker but cannot safely launch.
//
// 0x07cb4c21... adopted the live FeeLocker and took ownership, but its
// nextPositionId started at 0 while position 0 is in use — its first launch
// would have overwritten a live position instead of failing. It is therefore
// holding the locker hostage: nothing else can register, and it must not
// register anything itself.
//
// It is not stuck, because it inherited transferFeeLockerOwnership. So the way
// out is the same handover again, to a factory built with the right start id.
//
// Everything is asserted before the first transaction and again after the last.
// The dangerous intermediate state is the locker offered but not accepted, so
// gas for both is checked up front rather than discovered halfway.
//
// Usage: npx hardhat run scripts/creatorFeeRecover.ts --network robinhood
import { network } from "hardhat";

const BROKEN = "0x07cb4c21f9b8A3CfEb02B9FbadfbdC7a1C9Be006"; // owns the locker today
const ORIGINAL = "0xD5F6c6Ab9B74Ef7211B683904FE85BF1f69C3d9A"; // the real superseded factory
const FEE_LOCKER = "0x38719AEe4C5F127ED8761790911a75d67049561E";
const SPF = "0x7d63B2dde526C93307831979795511C08571B238"; // already deployed, stateless, reused
const UNISWAP_FACTORY = "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA";
const POSITION_MANAGER = "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3";
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const SWAP_ROUTER = "0xCaf681a66D020601342297493863E78C959E5cb2";
const PLATFORM_RECIPIENT = "0x72388d2b7ABaC743107a3251C6652B9d49C215C4";

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();
const before = await ethers.provider.getBalance(signer.address);
console.log("signer:", signer.address, "balance:", ethers.formatEther(before), "ETH\n");

const broken = await ethers.getContractAt("LaunchFactory", BROKEN, signer);
const original = await ethers.getContractAt("LaunchFactory", ORIGINAL, signer);
const locker = await ethers.getContractAt("FeeLocker", FEE_LOCKER, signer);

if ((await locker.owner()).toLowerCase() !== BROKEN.toLowerCase()) {
  throw new Error(`locker is owned by ${await locker.owner()}, not the factory this script expects`);
}
if ((await broken.owner()).toLowerCase() !== signer.address.toLowerCase()) {
  throw new Error("signer does not own the holding factory — it cannot hand the locker on");
}

// The high-water mark. Read from the ORIGINAL factory: it is the one that
// actually handed out every id the locker holds, and its counter is the only
// authoritative record of how far they go.
const startId = await original.nextPositionId();
console.log("start position id (from the original factory):", startId.toString());
const atStart = await locker.positions(startId);
if (atStart.exists) throw new Error(`position ${startId} is already in use — start id is too low`);
const beforeStart = await locker.positions(startId - 1n);
if (!beforeStart.exists) console.log(`  note: position ${startId - 1n} is unused; the id space may be sparse`);

// --- deploy ----------------------------------------------------------------
console.log("\n[1] deploy the replacement factory");
const factory = await (await ethers.getContractFactory("LaunchFactory")).deploy(
  UNISWAP_FACTORY,
  POSITION_MANAGER,
  WETH,
  signer.address,
  PLATFORM_RECIPIENT,
  SWAP_ROUTER,
  SPF,
  FEE_LOCKER,
  ORIGINAL, // fall back to the ORIGINAL, which holds the nine real mappings
  startId
);
await factory.waitForDeployment();
const NEW = await factory.getAddress();
console.log("    ", NEW);
console.log("     nextPositionId:", (await factory.nextPositionId()).toString());
console.log("     feeLocker:     ", await factory.feeLocker());
console.log("     previousFactory:", await factory.previousFactory());

if ((await factory.nextPositionId()) !== startId) throw new Error("start id did not take");
if ((await factory.feeLocker()).toLowerCase() !== FEE_LOCKER.toLowerCase()) throw new Error("wrong locker");

// --- fallback still good ----------------------------------------------------
console.log("\n[2] the nine live launches, through the replacement");
let bad = 0;
for (let id = 0n; id < startId; id++) {
  const pos = await locker.positions(id);
  if (!pos.exists) continue;
  const viaOld = await original.stakingPoolOf(pos.projectToken);
  const viaNew = await factory.stakingPoolOf(pos.projectToken);
  const good = viaNew.toLowerCase() === viaOld.toLowerCase() && viaNew !== ethers.ZeroAddress;
  if (!good) bad++;
  console.log(`    #${id} ${good ? "OK  " : "FAIL"} ${pos.projectToken} -> ${viaNew}`);
}
if (bad > 0) throw new Error(`${bad} launch(es) do not resolve — do not hand the locker over`);

// --- gas for both handover calls -------------------------------------------
const fee = await ethers.provider.getFeeData();
const gasPrice = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
const gasTransfer = await broken.transferFeeLockerOwnership.estimateGas(NEW);
const needed = (gasTransfer + 120_000n) * gasPrice * 2n;
const bal = await ethers.provider.getBalance(signer.address);
console.log("\n[3] handover, needs", ethers.formatEther(needed), "ETH, have", ethers.formatEther(bal));
if (bal < needed) throw new Error("not enough headroom to guarantee both calls land");

let tx = await broken.transferFeeLockerOwnership(NEW);
console.log("    offer:  ", tx.hash);
await tx.wait();
tx = await factory.acceptFeeLockerOwnership();
console.log("    accept: ", tx.hash);
await tx.wait();

const owner = await locker.owner();
console.log("    locker owner:", owner);
if (owner.toLowerCase() !== NEW.toLowerCase()) {
  console.log("\nHANDOVER INCOMPLETE — launching stays down. Retry acceptFeeLockerOwnership on", NEW);
  process.exitCode = 1;
} else {
  console.log("\nspent:", ethers.formatEther(before - (await ethers.provider.getBalance(signer.address))), "ETH");
  console.log("\nPut this in frontend/config/chains.ts AND indexer/src/config/chains.ts:");
  console.log(`  factoryAddress: "${NEW}"`);
}
