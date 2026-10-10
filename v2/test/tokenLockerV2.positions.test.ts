import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now, type LockerCtx } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const ZERO = ethers.ZeroAddress;

async function v3Position(ctx: LockerCtx, owner: any) {
  const id = await ctx.v3pm.nextId();
  await ctx.v3pm.mint(owner.address);
  await ctx.v3pm.connect(owner).approve(ctx.lockerAddress, id);
  return id;
}

async function v4Position(ctx: LockerCtx, owner: any) {
  const id = await ctx.v4pm.nextId();
  const key = { currency0: ZERO, currency1: await ctx.usdg.getAddress(), fee: 3000, tickSpacing: 60, hooks: ZERO };
  await ctx.v4pm.mint(owner.address, key);
  await ctx.v4pm.connect(owner).approve(ctx.lockerAddress, id);
  return id;
}

describe("TokenLockerV2 — LP positions", () => {
  it("locks a V3 position for the fee and returns it after the date", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v3Position(ctx, ctx.alice);
    const t = (await now()) + 5 * DAY;
    await expect(() => ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, t, { value: LOCK_FEE })).to.changeEtherBalance(ethers, ctx.feeWallet, LOCK_FEE);
    expect(await ctx.v3pm.ownerOf(id)).to.equal(ctx.lockerAddress);
    expect(await ctx.locker.getPositionLockCount()).to.equal(1n);
    await expect(ctx.locker.connect(ctx.alice).unlockPosition(1)).to.be.revertedWithCustomError(ctx.locker, "StillLocked");
    await time.increaseTo(t);
    await expect(ctx.locker.connect(ctx.bob).unlockPosition(1)).to.be.revertedWithCustomError(ctx.locker, "NotLockOwner");
    await ctx.locker.connect(ctx.alice).unlockPosition(1);
    expect(await ctx.v3pm.ownerOf(id)).to.equal(ctx.alice.address);
    await expect(ctx.locker.connect(ctx.alice).unlockPosition(1)).to.be.revertedWithCustomError(ctx.locker, "AlreadyWithdrawn");
  });

  it("collects a locked V3 position's fees to the owner's chosen address", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v3Position(ctx, ctx.alice);
    await ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, (await now()) + DAY, { value: LOCK_FEE });
    await ctx.token.mint(ctx.v3pm, 5n * E18);
    await ctx.usdg.mint(ctx.v3pm, 7_000_000n);
    await ctx.v3pm.setOwed(id, ctx.token, ctx.usdg, 5n * E18, 7_000_000n);
    await expect(ctx.locker.connect(ctx.bob).collectPositionFees(1, ctx.bob.address)).to.be.revertedWithCustomError(ctx.locker, "NotLockOwner");
    await ctx.locker.connect(ctx.alice).collectPositionFees(1, ctx.outsider.address);
    expect(await ctx.token.balanceOf(ctx.outsider.address)).to.equal(1_000_000n * E18 + 5n * E18);
    expect(await ctx.usdg.balanceOf(ctx.outsider.address)).to.equal(7_000_000n);
  });

  it("collects a locked V4 position's fees (native ETH included) with DECREASE_LIQUIDITY(0) + TAKE_PAIR", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v4Position(ctx, ctx.alice);
    await ctx.locker.connect(ctx.alice).lockPosition(ctx.v4pm, id, (await now()) + DAY, { value: LOCK_FEE });
    await ctx.deployer.sendTransaction({ to: await ctx.v4pm.getAddress(), value: E18 });
    await ctx.usdg.mint(ctx.v4pm, 3_000_000n);
    await ctx.v4pm.setOwed(id, E18, 3_000_000n);
    await expect(() => ctx.locker.connect(ctx.alice).collectPositionFees(1, ctx.bob.address)).to.changeEtherBalance(ethers, ctx.bob, E18);
    expect(await ctx.usdg.balanceOf(ctx.bob.address)).to.equal(3_000_000n);
    expect(await ctx.v4pm.lastRecipient()).to.equal(ctx.bob.address);
    expect(await ctx.v4pm.ownerOf(id)).to.equal(ctx.lockerAddress);
  });

  it("refuses unknown position managers and positions sent directly", async () => {
    const ctx = await loadFixture(deployLocker);
    const other = await ethers.deployContract("MockV3PositionManager");
    await other.mint(ctx.alice.address);
    await other.connect(ctx.alice).approve(ctx.lockerAddress, 1);
    await expect(ctx.locker.connect(ctx.alice).lockPosition(other, 1, (await now()) + DAY, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "UnknownPositionManager");
    const id = await v3Position(ctx, ctx.alice);
    await expect(
      ctx.v3pm.connect(ctx.alice)["safeTransferFrom(address,address,uint256)"](ctx.alice.address, ctx.lockerAddress, id),
    ).to.be.revertedWithCustomError(ctx.locker, "UnknownPositionManager");
  });

  it("refuses a past unlock date and a wrong fee", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v3Position(ctx, ctx.alice);
    await expect(ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, (await now()) - 1, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "UnlockInPast");
    await expect(ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, (await now()) + DAY, { value: 0n })).to.be.revertedWithCustomError(ctx.locker, "IncorrectLockFee");
  });
});
