import { network } from "hardhat";

export const LOCK_FEE = 10n ** 15n; // 0.001 ether
export const E18 = 10n ** 18n;
export const DAY = 86_400;

// Created once per test file that imports it; loadFixture snapshots per test.
export const conn = await network.create({ override: { allowBlocksWithSameTimestamp: true } });
export const { ethers, networkHelpers } = conn;

/// The locker with every external dependency it has: a V1 factory and pool, a real StakingPoolV2
/// implementation cloned by TestCloner (which plays the V2 factory) with a mock escrow, WETH, and mock
/// V3/V4 position managers. Pools and positions are created by the tests that need them.
export async function deployLocker() {
  const [deployer, alice, bob, feeWallet, outsider] = await ethers.getSigners();
  const token = await ethers.deployContract("MockERC20", ["Launch", "LT"]);
  const weth = await ethers.deployContract("MockWETH9");
  const usdg = await ethers.deployContract("MockERC20Decimals", ["Global Dollar", "USDG", 6]);
  const v1Factory = await ethers.deployContract("MockV1LockFactory");
  const escrow = await ethers.deployContract("MockLockerEscrow", [feeWallet.address]);
  const cloner = await ethers.deployContract("TestCloner");
  const stakingImpl = await ethers.deployContract("StakingPoolV2", [await cloner.getAddress(), await escrow.getAddress()]);
  const v3pm = await ethers.deployContract("MockV3PositionManager");
  const v4pm = await ethers.deployContract("MockV4PositionManager");
  const locker = await ethers.deployContract("TokenLockerV2", [
    deployer.address,
    feeWallet.address,
    await v1Factory.getAddress(),
    await cloner.getAddress(),
    await stakingImpl.getAddress(),
    await weth.getAddress(),
    await v3pm.getAddress(),
    await v4pm.getAddress(),
    LOCK_FEE,
  ]);
  const lockerAddress = await locker.getAddress();
  for (const s of [alice, bob, outsider]) {
    await token.mint(s.address, 1_000_000n * E18);
    await token.connect(s).approve(lockerAddress, ethers.MaxUint256);
  }
  return { locker, lockerAddress, token, weth, usdg, v1Factory, escrow, cloner, stakingImpl, v3pm, v4pm, deployer, alice, bob, feeWallet, outsider };
}

export type LockerCtx = Awaited<ReturnType<typeof deployLocker>>;

export async function now(): Promise<number> {
  return networkHelpers.time.latest();
}
