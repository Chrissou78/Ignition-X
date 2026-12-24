// Read-only preflight for the creator-fee cutover. Changes nothing.
//
// The cutover hands FeeLocker's ownership from the outgoing LaunchFactory to
// the incoming one, and that is a one-way door: once transferred, the old
// factory can no longer registerPosition, so it can no longer launch. This
// script answers the questions worth answering BEFORE opening that door —
// which locker is live, who owns it, whether our signer can perform the
// transfer at all, and which staking pools would need the fallback to keep
// resolving afterwards.
//
// Usage: npx hardhat run scripts/creatorFeePreflight.ts --network robinhoodTestnet
import { network } from "hardhat";

// Default is the testnet factory in frontend/config/chains.ts and indexer/src/config/chains.ts (0x0707...). It was
// 0x8D2b7C51..., a LaunchFactory that has never launched anything; override with CURRENT_FACTORY for any other.
const CURRENT_FACTORY = process.env.CURRENT_FACTORY ?? "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd";

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();

const net = await ethers.provider.getNetwork();
console.log("chainId:", net.chainId.toString());
console.log("signer: ", signer.address);
console.log("balance:", ethers.formatEther(await ethers.provider.getBalance(signer.address)), "ETH");
console.log("");

const factory = await ethers.getContractAt("LaunchFactory", CURRENT_FACTORY, signer);

console.log("current factory:", CURRENT_FACTORY);
const owner = await factory.owner();
const feeLocker = await factory.feeLocker();
const stakingPoolFactory = await factory.stakingPoolFactory();
const nextPositionId = await factory.nextPositionId();
console.log("  owner:             ", owner);
console.log("  feeLocker:         ", feeLocker);
console.log("  stakingPoolFactory:", stakingPoolFactory);
console.log("  nextPositionId:    ", nextPositionId.toString());
console.log("  uniswapFactory:    ", await factory.uniswapFactory());
console.log("  positionManager:   ", await factory.positionManager());
console.log("  weth:              ", await factory.weth());
console.log("  swapRouter:        ", await factory.swapRouter());
console.log("");

const locker = await ethers.getContractAt("FeeLocker", feeLocker, signer);
const lockerOwner = await locker.owner();
console.log("feeLocker owner:", lockerOwner);
console.log(
  "  owned by the current factory:",
  lockerOwner.toLowerCase() === CURRENT_FACTORY.toLowerCase() ? "YES" : "NO — investigate before proceeding"
);
console.log("  platformRecipient:", await locker.platformRecipient());
console.log("");

const canTransfer = owner.toLowerCase() === signer.address.toLowerCase();
console.log("signer owns the current factory:", canTransfer ? "YES" : "NO");
if (!canTransfer) {
  console.log("  -> transferFeeLockerOwnership is onlyOwner. Without this the cutover cannot be done");
  console.log("     from this key, and deploying the new factory would strand it.");
}
console.log("");

// Every registered position, and which reward target it currently pays. These
// are exactly the launches whose staking must survive the cutover, and the set
// the new factory's stakingPoolOf fallback has to cover.
console.log("positions registered on the live locker:");
let found = 0;
for (let id = 1n; id < nextPositionId + 1n; id++) {
  const pos = await locker.positions(id);
  if (!pos.exists) continue;
  found++;
  const token = await ethers.getContractAt("LaunchToken", pos.projectToken, signer);
  let symbol = "?";
  try {
    symbol = await token.symbol();
  } catch {}
  const mapped = await factory.stakingPoolOf(pos.projectToken);
  console.log(
    `  #${id} ${symbol.padEnd(10)} token=${pos.projectToken} target=${pos.stakingPool}` +
      ` mappedOnFactory=${mapped}` +
      (mapped.toLowerCase() === pos.stakingPool.toLowerCase() ? "" : "  <-- MISMATCH")
  );
}
if (found === 0) console.log("  (none)");
console.log("");
console.log(`${found} position(s). After the cutover each must still resolve through the new`);
console.log("factory's stakingPoolOf fallback, which is what the live test checks next.");
