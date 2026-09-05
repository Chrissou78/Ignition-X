// Full live rehearsal of the creator-fee cutover on robinhood-testnet.
//
// WHY A REHEARSAL RATHER THAN CUTTING OVER THE EXISTING TESTNET FACTORY. That
// factory is owned by the mainnet deployer key, not this one, and it has
// nextPositionId == 0 — no launches. Cutting it over would prove nothing about
// the part that can actually go wrong: whether launches made BEFORE the
// cutover still resolve afterwards. So this stands up a complete stack under a
// key we control, launches through it, and only then performs the cutover.
//
// What it proves, in order:
//   1. a staking launch made before the cutover still resolves after it,
//      through the new factory's stakingPoolOf fallback  <-- the risky one
//   2. FeeLocker ownership actually moves, and the new factory can register
//   3. a creator-fee launch banks fees and pays out 95/5 on claim
//   4. a staking launch still behaves exactly as before
//   5. the admin toggle repoints a live position between modes
//
// Usage: npx hardhat run scripts/creatorFeeRehearsal.ts --network robinhoodTestnet
import { network } from "hardhat";

const UNISWAP_FACTORY = "0x19af36108D7c16026e37e7973274a0Ba1FD46380";
const POSITION_MANAGER = "0x7C9A1a734CC321B2fA96064733a2b74d748EFa2e";
const WETH = "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9";
const SWAP_ROUTER = "0x11B486c5cA62331F06C21cc84AB15Fd2676035d0";

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();

const PLATFORM = signer.address; // so fee movements are observable on one balance
const tag = Math.floor(Date.now() / 1000) % 100000;

const ok = (label: string, pass: boolean, detail = "") => {
  console.log(`  ${pass ? "PASS" : "**FAIL**"}  ${label}${detail ? "  " + detail : ""}`);
  if (!pass) process.exitCode = 1;
};

// Read TokenLaunched out of the transaction's OWN receipt rather than via
// queryFilter. The testnet RPC here is Alchemy, and its free tier rejects an
// eth_getLogs spanning more than 10 blocks — the same limit that made the
// historical backfills unusable against it. The receipt needs no log query.
function launchedFrom(receipt: any, factory: any) {
  for (const log of receipt.logs) {
    try {
      const parsed = factory.interface.parseLog(log);
      if (parsed?.name === "TokenLaunched") return parsed.args;
    } catch {
      /* not this contract's event */
    }
  }
  throw new Error("TokenLaunched not present in receipt");
}

const emptyInfo = {
  deployer: ethers.ZeroAddress,
  logo: "",
  description: "",
  socials: { telegram: "", twitter: "", discord: "", website: "", farcaster: "" },
};

console.log("signer:", signer.address);
console.log("balance:", ethers.formatEther(await ethers.provider.getBalance(signer.address)), "ETH\n");

// ---------------------------------------------------------------- stage 1
console.log("[1] deploy the OUTGOING stack (stands in for the live factory)");
const SPF = await ethers.getContractFactory("StakingPoolFactory");
const spfOld = await SPF.deploy();
await spfOld.waitForDeployment();

const LF = await ethers.getContractFactory("LaunchFactory");
const oldFactory = await LF.deploy(
  UNISWAP_FACTORY,
  POSITION_MANAGER,
  WETH,
  signer.address,
  PLATFORM,
  SWAP_ROUTER,
  await spfOld.getAddress(),
  ethers.ZeroAddress, // no locker to adopt -> deploys its own, as the live one did
  ethers.ZeroAddress,
  0
);
await oldFactory.waitForDeployment();
const oldAddr = await oldFactory.getAddress();
const lockerAddr = await oldFactory.feeLocker();
console.log("  oldFactory:", oldAddr);
console.log("  feeLocker: ", lockerAddr);

// Zeroed on BOTH factories: the cooldown is per-factory, and while this
// wallet is inside it every createToken reverts for that reason — which
// would make the "the old factory can no longer launch" check below pass
// without testing anything.
await (await oldFactory.setLaunchCooldown(0)).wait();
const launchFee = await oldFactory.launchFee();

// ---------------------------------------------------------------- stage 2
console.log("\n[2] launch a STAKING token through it, before any cutover");
const firstBuy = ethers.parseEther("0.02");
let tx = await oldFactory.createToken(`Legacy ${tag}`, `LEG${tag}`, firstBuy, 0, emptyInfo, false, {
  value: launchFee + firstBuy,
});
const legacy = launchedFrom(await tx.wait(), oldFactory);
const legacyTokenAddr = legacy.token as string;
const legacyPositionId = legacy.positionId as bigint;
console.log("  token:   ", legacyTokenAddr);
console.log("  position:", legacyPositionId.toString());
const legacyPoolBefore = await oldFactory.stakingPoolOf(legacyTokenAddr);
console.log("  stakingPoolOf (old factory):", legacyPoolBefore);
ok("legacy launch created a staking pool", legacyPoolBefore !== ethers.ZeroAddress);

// ---------------------------------------------------------------- stage 3
console.log("\n[3] deploy the INCOMING factory, adopting the live locker");
const spfNew = await SPF.deploy();
await spfNew.waitForDeployment();
const newFactory = await LF.deploy(
  UNISWAP_FACTORY,
  POSITION_MANAGER,
  WETH,
  signer.address,
  PLATFORM,
  SWAP_ROUTER,
  await spfNew.getAddress(),
  lockerAddr, // ADOPT
  oldAddr, // fall back to for stakingPoolOf
  await oldFactory.nextPositionId() // clear the ids the adopted locker already uses
);
await newFactory.waitForDeployment();
const newAddr = await newFactory.getAddress();
console.log("  newFactory:", newAddr);
// launchCooldown defaults to an hour and is per-factory; this script makes
// several launches through the new factory in a row.
await (await newFactory.setLaunchCooldown(0)).wait();
ok("new factory adopted the same locker", (await newFactory.feeLocker()).toLowerCase() === lockerAddr.toLowerCase());

// ---------------------------------------------------------------- stage 4
console.log("\n[4] THE CRITICAL CHECK: does the pre-cutover launch still resolve?");
const viaFallback = await newFactory.stakingPoolOf(legacyTokenAddr);
console.log("  new factory stakingPoolOf:", viaFallback);
ok(
  "legacy token's staking pool resolves through the new factory",
  viaFallback.toLowerCase() === legacyPoolBefore.toLowerCase(),
  `(expected ${legacyPoolBefore})`
);

// ---------------------------------------------------------------- stage 5
console.log("\n[5] cutover: hand FeeLocker ownership to the new factory");
const locker = await ethers.getContractAt("FeeLocker", lockerAddr, signer);

// TWO steps. FeeLocker is Ownable2Step, so the offer alone changes nothing —
// this is precisely what the first run of this script caught.
tx = await oldFactory.transferFeeLockerOwnership(newAddr);
await tx.wait();
console.log("  after offer   — owner:", await locker.owner(), "pending:", await locker.pendingOwner());
ok(
  "the offer alone does NOT move ownership",
  (await locker.owner()).toLowerCase() === oldAddr.toLowerCase() &&
    (await locker.pendingOwner()).toLowerCase() === newAddr.toLowerCase()
);

tx = await newFactory.acceptFeeLockerOwnership();
await tx.wait();
console.log("  after accept  — owner:", await locker.owner());
ok("ownership moved once accepted", (await locker.owner()).toLowerCase() === newAddr.toLowerCase());

// Checked by static call against the OWNERSHIP error specifically. A plain
// revert would also be produced by the launch cooldown, which this wallet is
// inside — passing on the wrong reason is not passing.
try {
  await oldFactory.createToken.staticCall(`Dead ${tag}`, `DEAD${tag}`, 0, 0, emptyInfo, false, { value: launchFee });
  ok("old factory can no longer register positions", false, "the call succeeded");
} catch (err: any) {
  const data: string = err?.data ?? err?.info?.error?.data ?? "";
  const isOwnership = typeof data === "string" && data.startsWith("0x118cdaa7");
  const isCooldown = !isOwnership;
  ok(
    "old factory can no longer register positions",
    isOwnership,
    isCooldown ? `(reverted, but not on ownership: ${String(data).slice(0, 10)} — cooldown, inconclusive)` : ""
  );
}

// ---------------------------------------------------------------- stage 6
console.log("\n[6] CREATOR-FEE launch through the new factory");
tx = await newFactory.createToken(`Creator ${tag}`, `CRT${tag}`, firstBuy, 0, emptyInfo, true, {
  value: launchFee + firstBuy,
});
const c = launchedFrom(await tx.wait(), newFactory);
const cToken = c.token as string;
const cPosition = c.positionId as bigint;
const cPool = c.pool as string;
const vaultAddr = await newFactory.creatorFeeVaultOf(cToken);
console.log("  token:  ", cToken);
console.log("  vault:  ", vaultAddr);
ok("a creator vault was deployed", vaultAddr !== ethers.ZeroAddress);
ok("stakingPoolOf stays zero for it", (await newFactory.stakingPoolOf(cToken)) === ethers.ZeroAddress);
const cPos = await locker.positions(cPosition);
ok("the position pays the vault", cPos.stakingPool.toLowerCase() === vaultAddr.toLowerCase());

// ---------------------------------------------------------------- stage 7
console.log("\n[7] fees: collect, then claim, and check the split");
const vault = await ethers.getContractAt("CreatorFeeVault", vaultAddr, signer);
tx = await locker.collectAndDistribute(cPosition);
await tx.wait();
const wethAccrued = await vault.wethAccrued();
const tokenAccrued = await vault.tokenAccrued();
console.log("  banked WETH: ", ethers.formatEther(wethAccrued));
console.log("  banked token:", ethers.formatEther(tokenAccrued));
ok("the first buy's fees reached the vault", wethAccrued > 0n || tokenAccrued > 0n);

if (wethAccrued > 0n || tokenAccrued > 0n) {
  const [pWeth, pTok, pWethFee, pTokFee] = await vault.previewClaim();
  const wethToken = await ethers.getContractAt("LaunchToken", WETH, signer);
  const projToken = await ethers.getContractAt("LaunchToken", cToken, signer);
  const wBefore = await wethToken.balanceOf(signer.address);
  const tBefore = await projToken.balanceOf(signer.address);

  tx = await vault.claim();
  await tx.wait();

  const wGained = (await wethToken.balanceOf(signer.address)) - wBefore;
  const tGained = (await projToken.balanceOf(signer.address)) - tBefore;
  // creator and platform are the same signer here, so a claim returns the
  // whole banked amount to this wallet — split across two transfers.
  console.log("  claim preview: creator", ethers.formatEther(pWeth), "WETH, fee", ethers.formatEther(pWethFee));
  ok("claim moved the full banked WETH to creator+platform", wGained >= wethAccrued - 2n && wGained <= wethAccrued + 2n);
  ok("claim moved the full banked token to creator+platform", tGained >= tokenAccrued - 2n && tGained <= tokenAccrued + 2n);
  const feePct = wethAccrued > 0n ? Number((pWethFee * 10000n) / wethAccrued) / 100 : 0;
  ok("platform fee is 5%", Math.abs(feePct - 5) < 0.01, `measured ${feePct}%`);
  ok("vault is emptied", (await vault.wethAccrued()) === 0n && (await vault.tokenAccrued()) === 0n);
}

// ---------------------------------------------------------------- stage 8
console.log("\n[8] STAKING launch through the new factory still works");
tx = await newFactory.createToken(`Staking ${tag}`, `STK${tag}`, 0, 0, emptyInfo, false, { value: launchFee });
const sEv = launchedFrom(await tx.wait(), newFactory);
const sToken = sEv.token as string;
const sPosition = sEv.positionId as bigint;
const sPoolAddr = await newFactory.stakingPoolOf(sToken);
ok("a staking pool was deployed", sPoolAddr !== ethers.ZeroAddress);
ok("no vault for it", (await newFactory.creatorFeeVaultOf(sToken)) === ethers.ZeroAddress);
ok(
  "the position pays the staking pool",
  (await locker.positions(sPosition)).stakingPool.toLowerCase() === sPoolAddr.toLowerCase()
);

// ---------------------------------------------------------------- stage 9
console.log("\n[9] admin toggle: switch the creator-fee launch to staking");
tx = await newFactory.deployRewardTargetFor(cToken, cPool, cPosition, false, ethers.ZeroAddress);
await tx.wait();
const switchedPool = await newFactory.stakingPoolOf(cToken);
console.log("  deployed staking pool:", switchedPool);
ok("a staking pool now exists for it", switchedPool !== ethers.ZeroAddress);
ok(
  "deploying alone did NOT redirect the fees",
  (await locker.positions(cPosition)).stakingPool.toLowerCase() === vaultAddr.toLowerCase()
);

tx = await newFactory.setPositionRewardTarget(cPosition, switchedPool);
await tx.wait();
ok(
  "the position now pays the staking pool",
  (await locker.positions(cPosition)).stakingPool.toLowerCase() === switchedPool.toLowerCase()
);
ok("the vault survives so banked fees stay claimable", (await vault.creator()) === signer.address);

console.log("\n---------------------------------------------------------------");
console.log("addresses for reference:");
console.log("  oldFactory :", oldAddr);
console.log("  newFactory :", newAddr);
console.log("  feeLocker  :", lockerAddr);
console.log("  spfNew     :", await spfNew.getAddress());
console.log("  legacyToken:", legacyTokenAddr);
console.log("  creatorTok :", cToken, "vault", vaultAddr);
console.log("  stakingTok :", sToken);
console.log(process.exitCode ? "\nSOME CHECKS FAILED" : "\nALL CHECKS PASSED");
