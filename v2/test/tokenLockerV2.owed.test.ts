import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const POOL_ID = ethers.id("owed-test-pool");

/// A V2 launch whose reward currency is an issuer-freezable token (like USDG or a stock token), staked
/// through a real StakingPoolV2 clone made by TestCloner (the V2 factory the locker trusts).
async function owedFixture() {
  const ctx = await deployLocker();
  const { token, cloner, stakingImpl, escrow, deployer, locker, alice } = ctx;
  const reward = await ethers.deployContract("MockFreezableERC20", ["Freezable Reward", "FRZ"]);
  const initData = stakingImpl.interface.encodeFunctionData("initialize", [await token.getAddress(), await reward.getAddress(), POOL_ID]);
  const receipt = await (await cloner.clone(await stakingImpl.getAddress(), initData)).wait();
  const cloned = receipt!.logs.map((l: any) => cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned");
  const poolAddress: string = cloned!.args.clone;
  await reward.mint(deployer.address, 1_000_000n * E18);
  await reward.approve(await escrow.getAddress(), ethers.MaxUint256);
  const rewardAddress = await reward.getAddress();

  const unlockAt = (await now()) + 10 * DAY;
  await locker.connect(alice).lock(await token.getAddress(), 100n * E18, unlockAt, poolAddress, { value: LOCK_FEE });
  await escrow.pay(poolAddress, rewardAddress, 100n * E18);
  return { ...ctx, reward, rewardAddress, poolAddress, unlockAt };
}

describe("TokenLockerV2 — owed payouts and previews", () => {
  it("wires a genuine V2 pool and previews the unlock including what the pool still holds", async () => {
    const ctx = await loadFixture(owedFixture);
    const [kind, pool, total, currencies] = await ctx.locker.poolOf(ctx.token);
    expect(kind).to.equal(2n);
    expect(pool).to.equal(ctx.poolAddress);
    expect(total).to.equal(100n * E18);
    expect([...currencies]).to.deep.equal([ctx.rewardAddress]);
    const [principal, cur, net, fees] = await ctx.locker.previewUnlock(1);
    expect(principal).to.equal(100n * E18);
    expect([...cur]).to.deep.equal([ctx.rewardAddress]);
    expect([...net]).to.deep.equal([90n * E18]);
    expect([...fees]).to.deep.equal([10n * E18]);
    const [, pending] = await ctx.locker.pendingRewards(1);
    expect([...pending]).to.deep.equal([90n * E18]);
  });

  it("a frozen owner does not block the unlock: the principal is returned and the reward is owed, then withdrawn", async () => {
    const ctx = await loadFixture(owedFixture);
    const { locker, alice, reward, rewardAddress, feeWallet, token, unlockAt } = ctx;
    await time.increaseTo(unlockAt);
    await reward.setFrozen(alice.address, true);

    const before = await token.balanceOf(alice.address);
    await expect(locker.connect(alice).unlock(1))
      .to.emit(locker, "RewardOwed")
      .withArgs(1n, rewardAddress, 90n * E18)
      .and.to.emit(locker, "Unlocked");
    expect((await token.balanceOf(alice.address)) - before).to.equal(100n * E18);
    expect(await reward.balanceOf(feeWallet.address)).to.equal(10n * E18);
    expect(await reward.balanceOf(alice.address)).to.equal(0n);
    const [cur, owed] = await locker.owedOf(1);
    expect([...cur]).to.deep.equal([rewardAddress]);
    expect([...owed]).to.deep.equal([90n * E18]);
    expect(await reward.balanceOf(ctx.lockerAddress)).to.equal(90n * E18);

    // the lock is withdrawn, previews show nothing left, and only the owner can collect what is owed
    const [principal, , net] = await locker.previewUnlock(1);
    expect(principal).to.equal(0n);
    expect([...net]).to.deep.equal([0n]);
    await expect(locker.connect(ctx.bob).withdrawOwed(1)).to.be.revertedWithCustomError(locker, "NotLockOwner");
    await expect(locker.connect(alice).withdrawOwed(1)).to.be.revertedWithCustomError(reward, "AccountFrozen");
    expect([...(await locker.owedOf(1))[1]]).to.deep.equal([90n * E18]); // the failed attempt changed nothing

    await reward.setFrozen(alice.address, false);
    await expect(locker.connect(alice).withdrawOwed(1)).to.emit(locker, "OwedPaid").withArgs(1n, rewardAddress, 90n * E18);
    expect(await reward.balanceOf(alice.address)).to.equal(90n * E18);
    expect([...(await locker.owedOf(1))[1]]).to.deep.equal([0n]);
    await expect(locker.connect(alice).withdrawOwed(1)).to.be.revertedWithCustomError(locker, "NothingToClaim");
    await expect(locker.withdrawOwed(99)).to.be.revertedWithCustomError(locker, "LockNotFound");
  });

  it("a frozen owner does not block claimRewards either", async () => {
    const ctx = await loadFixture(owedFixture);
    const { locker, alice, reward, rewardAddress } = ctx;
    await reward.setFrozen(alice.address, true);
    await expect(locker.connect(alice).claimRewards(1)).to.emit(locker, "RewardOwed").withArgs(1n, rewardAddress, 90n * E18);
    expect([...(await locker.owedOf(1))[1]]).to.deep.equal([90n * E18]);
    // the lock itself is still intact and unlockable later
    const [, , total] = await locker.poolOf(ctx.token);
    expect(total).to.equal(100n * E18);
  });

  it("a frozen fee wallet does not block the unlock: the fee is owed and anyone can push it later", async () => {
    const ctx = await loadFixture(owedFixture);
    const { locker, alice, outsider, reward, rewardAddress, feeWallet, unlockAt } = ctx;
    await time.increaseTo(unlockAt);
    await reward.setFrozen(feeWallet.address, true);

    await expect(locker.connect(alice).unlock(1)).to.emit(locker, "FeeOwed").withArgs(rewardAddress, 10n * E18);
    expect(await reward.balanceOf(alice.address)).to.equal(90n * E18);
    expect(await locker.feesOwed(rewardAddress)).to.equal(10n * E18);
    expect([...(await locker.owedOf(1))[1]]).to.deep.equal([0n]);

    await expect(locker.connect(outsider).withdrawOwedFees(rewardAddress)).to.be.revertedWithCustomError(reward, "AccountFrozen");
    expect(await locker.feesOwed(rewardAddress)).to.equal(10n * E18);

    await reward.setFrozen(feeWallet.address, false);
    await locker.connect(outsider).withdrawOwedFees(rewardAddress);
    expect(await reward.balanceOf(feeWallet.address)).to.equal(10n * E18);
    expect(await locker.feesOwed(rewardAddress)).to.equal(0n);
    await expect(locker.withdrawOwedFees(rewardAddress)).to.be.revertedWithCustomError(locker, "NothingToClaim");
  });
});

describe("TokenLockerV2 — previews", () => {
  it("previewUnlock on a plain lock: the principal until it is withdrawn, never a reward", async () => {
    const ctx = await loadFixture(deployLocker);
    const unlockAt = (await now()) + 5 * DAY;
    await ctx.locker.connect(ctx.alice).lock(ctx.token, 7n * E18, unlockAt, ethers.ZeroAddress, { value: LOCK_FEE });
    let [principal, cur, net, fees] = await ctx.locker.previewUnlock(1);
    expect(principal).to.equal(7n * E18);
    expect([cur.length, net.length, fees.length]).to.deep.equal([0, 0, 0]);
    await time.increaseTo(unlockAt);
    [principal] = await ctx.locker.previewUnlock(1); // still what an unlock now would pay
    expect(principal).to.equal(7n * E18);
    await ctx.locker.connect(ctx.alice).unlock(1);
    [principal] = await ctx.locker.previewUnlock(1);
    expect(principal).to.equal(0n);
    await expect(ctx.locker.previewUnlock(0)).to.be.revertedWithCustomError(ctx.locker, "LockNotFound");
    await expect(ctx.locker.previewUnlock(2)).to.be.revertedWithCustomError(ctx.locker, "LockNotFound");
  });

  it("getScheduleSummary reports a vesting schedule's progress", async () => {
    const ctx = await loadFixture(deployLocker);
    const first = (await now()) + DAY;
    await ctx.locker.connect(ctx.alice).lockVesting(ctx.token, 90n * E18, first, DAY, 3, ethers.ZeroAddress, { value: LOCK_FEE });
    let s = await ctx.locker.getScheduleSummary(1);
    expect(s.token).to.equal(await ctx.token.getAddress());
    expect(s.owner).to.equal(ctx.alice.address);
    expect(s.totalAmount).to.equal(90n * E18);
    expect(s.withdrawnAmount).to.equal(0n);
    expect(s.tranches).to.equal(3n);
    expect(s.nextUnlockTime).to.equal(BigInt(first));

    await time.increaseTo(first);
    await ctx.locker.connect(ctx.alice).unlock(1);
    s = await ctx.locker.getScheduleSummary(1);
    expect(s.withdrawnAmount).to.equal(30n * E18);
    expect(s.nextUnlockTime).to.equal(BigInt(first + DAY));

    await time.increaseTo(first + 2 * DAY);
    await ctx.locker.connect(ctx.alice).unlock(2);
    await ctx.locker.connect(ctx.alice).unlock(3);
    s = await ctx.locker.getScheduleSummary(1);
    expect(s.withdrawnAmount).to.equal(90n * E18);
    expect(s.nextUnlockTime).to.equal(0n);

    await expect(ctx.locker.getScheduleSummary(0)).to.be.revertedWithCustomError(ctx.locker, "ScheduleNotFound");
    await expect(ctx.locker.getScheduleSummary(2)).to.be.revertedWithCustomError(ctx.locker, "ScheduleNotFound");
  });
});
