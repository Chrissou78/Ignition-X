import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const POOL_ID = ethers.id("gas-test-pool");

// GasBurnERC20.TransferMode / BalanceMode
const T = { Normal: 0, BurnGas: 1, Revert: 2, ReturnFalse: 3, NoReturnData: 4 };
const B = { Normal: 0, Revert: 1, BurnGas: 2 };

/// A V2 launch (real StakingPoolV2 clone) whose reward currency misbehaves toward the locker only.
async function gasFixture() {
  const ctx = await deployLocker();
  const { token, cloner, stakingImpl, escrow, deployer, locker, lockerAddress, alice } = ctx;
  const reward = await ethers.deployContract("GasBurnERC20", ["Hostile Reward", "HST"]);
  const initData = stakingImpl.interface.encodeFunctionData("initialize", [await token.getAddress(), await reward.getAddress(), POOL_ID]);
  const receipt = await (await cloner.clone(await stakingImpl.getAddress(), initData)).wait();
  const cloned = receipt!.logs.map((l: any) => cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned");
  const poolAddress: string = cloned!.args.clone;
  await reward.mint(deployer.address, 1_000_000n * E18);
  await reward.approve(await escrow.getAddress(), ethers.MaxUint256);
  await reward.setTarget(lockerAddress);
  const rewardAddress = await reward.getAddress();

  const unlockAt = (await now()) + 10 * DAY;
  await locker.connect(alice).lock(await token.getAddress(), 100n * E18, unlockAt, poolAddress, { value: LOCK_FEE });
  await escrow.pay(poolAddress, rewardAddress, 100n * E18);
  return { ...ctx, reward, rewardAddress, poolAddress, unlockAt };
}

describe("TokenLockerV2 — a hostile reward currency never blocks principal", () => {
  it("(a) a transfer that burns all gas: the unlock still returns the principal; reward and fee are owed, then withdrawable", async () => {
    const ctx = await loadFixture(gasFixture);
    const { locker, alice, reward, rewardAddress, feeWallet, token, unlockAt, outsider } = ctx;
    await time.increaseTo(unlockAt);
    await reward.setTransferMode(T.BurnGas);

    const before = await token.balanceOf(alice.address);
    await expect(locker.connect(alice).unlock(1))
      .to.emit(locker, "RewardOwed").withArgs(1n, rewardAddress, 90n * E18)
      .and.to.emit(locker, "FeeOwed").withArgs(rewardAddress, 10n * E18)
      .and.to.emit(locker, "Unlocked");
    expect((await token.balanceOf(alice.address)) - before).to.equal(100n * E18);
    expect(await reward.balanceOf(alice.address)).to.equal(0n);
    expect(await reward.balanceOf(feeWallet.address)).to.equal(0n);
    expect(await reward.balanceOf(ctx.lockerAddress)).to.equal(100n * E18); // nothing lost
    expect([...(await locker.owedOf(1))[1]]).to.deep.equal([90n * E18]);
    expect(await locker.feesOwed(rewardAddress)).to.equal(10n * E18);

    // once the token behaves, both are collectable
    await reward.setTransferMode(T.Normal);
    await locker.connect(alice).withdrawOwed(1);
    await locker.connect(outsider).withdrawOwedFees(rewardAddress);
    expect(await reward.balanceOf(alice.address)).to.equal(90n * E18);
    expect(await reward.balanceOf(feeWallet.address)).to.equal(10n * E18);
  });

  it("(a) the burn is bounded: the whole unlock stays well under 1M gas", async () => {
    const ctx = await loadFixture(gasFixture);
    const { locker, alice, reward, unlockAt } = ctx;
    await time.increaseTo(unlockAt);
    await reward.setTransferMode(T.BurnGas);
    const receipt = await (await locker.connect(alice).unlock(1)).wait();
    expect(receipt!.gasUsed).to.be.lessThan(1_000_000n); // two legs at <= 300k each, plus the rest
  });

  for (const [name, mode] of [["reverts", B.Revert], ["burns all gas", B.BurnGas]] as const) {
    it(`(b) a balanceOf that ${name}: the harvest is skipped, the unlock returns the principal, claimRewards does not revert on it`, async () => {
      const ctx = await loadFixture(gasFixture);
      const { locker, alice, reward, token, unlockAt, poolAddress } = ctx;
      await reward.setBalanceMode(mode);

      // nothing could be booked, so there is nothing to claim: the failure is NothingToClaim, not the token's
      await expect(locker.connect(alice).claimRewards(1)).to.be.revertedWithCustomError(locker, "NothingToClaim");

      await time.increaseTo(unlockAt);
      const before = await token.balanceOf(alice.address);
      await expect(locker.connect(alice).unlock(1))
        .to.emit(locker, "HarvestSkipped").withArgs(await token.getAddress(), poolAddress)
        .and.to.emit(locker, "Unlocked");
      expect((await token.balanceOf(alice.address)) - before).to.equal(100n * E18);
      // the pool was never claimed, so the reward is still there, not unaccounted in the locker
      expect(await reward.balanceOf(poolAddress)).to.equal(100n * E18);
      expect(await reward.balanceOf(ctx.lockerAddress)).to.equal(0n);
      expect([...(await locker.owedOf(1))[1]]).to.deep.equal([0n]);
    });
  }

  it("(b) once balanceOf works again the skipped reward is harvested and paid", async () => {
    const ctx = await loadFixture(gasFixture);
    const { locker, alice, reward, feeWallet } = ctx;
    await reward.setBalanceMode(B.Revert);
    await expect(locker.connect(alice).claimRewards(1)).to.be.revertedWithCustomError(locker, "NothingToClaim");
    await reward.setBalanceMode(B.Normal);
    await locker.connect(alice).claimRewards(1);
    expect(await reward.balanceOf(alice.address)).to.equal(90n * E18);
    expect(await reward.balanceOf(feeWallet.address)).to.equal(10n * E18);
  });

  it("(b) a new lock into a pool whose reward balanceOf reverts still succeeds (harvest skipped)", async () => {
    const ctx = await loadFixture(gasFixture);
    const { locker, bob, reward, token, poolAddress } = ctx;
    await reward.setBalanceMode(B.Revert);
    const unlockAt = (await now()) + 10 * DAY;
    await expect(locker.connect(bob).lock(await token.getAddress(), 5n * E18, unlockAt, poolAddress, { value: LOCK_FEE }))
      .to.emit(locker, "HarvestSkipped");
  });

  it("(c) a transfer that returns false: both legs are owed, the principal is returned", async () => {
    const ctx = await loadFixture(gasFixture);
    const { locker, alice, reward, rewardAddress, token, unlockAt } = ctx;
    await time.increaseTo(unlockAt);
    await reward.setTransferMode(T.ReturnFalse);
    const before = await token.balanceOf(alice.address);
    await expect(locker.connect(alice).unlock(1))
      .to.emit(locker, "RewardOwed").withArgs(1n, rewardAddress, 90n * E18)
      .and.to.emit(locker, "FeeOwed").withArgs(rewardAddress, 10n * E18);
    expect((await token.balanceOf(alice.address)) - before).to.equal(100n * E18);
    expect(await reward.balanceOf(alice.address)).to.equal(0n);
  });

  it("a transfer that reverts: both legs are owed too", async () => {
    const ctx = await loadFixture(gasFixture);
    const { locker, alice, reward, rewardAddress, unlockAt } = ctx;
    await time.increaseTo(unlockAt);
    await reward.setTransferMode(T.Revert);
    await expect(locker.connect(alice).unlock(1))
      .to.emit(locker, "RewardOwed").withArgs(1n, rewardAddress, 90n * E18)
      .and.to.emit(locker, "FeeOwed").withArgs(rewardAddress, 10n * E18);
  });

  it("(d) a transfer that returns no data (USDT-style) is a successful payout", async () => {
    const ctx = await loadFixture(gasFixture);
    const { locker, alice, reward, feeWallet, token, unlockAt } = ctx;
    await time.increaseTo(unlockAt);
    await reward.setTransferMode(T.NoReturnData);
    const before = await token.balanceOf(alice.address);
    await expect(locker.connect(alice).unlock(1))
      .to.emit(locker, "Unlocked")
      .and.not.to.emit(locker, "RewardOwed")
      .and.not.to.emit(locker, "FeeOwed");
    expect((await token.balanceOf(alice.address)) - before).to.equal(100n * E18);
    expect(await reward.balanceOf(alice.address)).to.equal(90n * E18);
    expect(await reward.balanceOf(feeWallet.address)).to.equal(10n * E18);
  });
});

describe("TokenLockerV2 — a native-ETH owner that burns gas", () => {
  it("is paid WETH on claim and on unlock, and the unlock still returns the principal within a bounded gas use", async () => {
    const ctx = await loadFixture(deployLocker);
    const { token, cloner, stakingImpl, escrow, locker, lockerAddress, weth, feeWallet } = ctx;
    const ZERO = ethers.ZeroAddress;
    const initData = stakingImpl.interface.encodeFunctionData("initialize", [await token.getAddress(), ZERO, POOL_ID]);
    const cloned = (await (await cloner.clone(await stakingImpl.getAddress(), initData)).wait())!.logs
      .map((l: any) => cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned");
    const poolAddress: string = cloned!.args.clone;

    const owner = await ethers.deployContract("GasBurnOwner");
    const ownerAddress = await owner.getAddress();
    await token.mint(ownerAddress, 10n * E18);
    await owner.approve(await token.getAddress(), lockerAddress, ethers.MaxUint256);
    const unlockAt = (await now()) + DAY;
    await owner.exec(lockerAddress, locker.interface.encodeFunctionData("lock", [await token.getAddress(), 2n * E18, unlockAt, poolAddress]), { value: LOCK_FEE });

    // claim: 1 ETH of yield, 0.9 to the owner, whose receive() burns the whole 300k allowance, so it arrives as WETH
    await escrow.pay(poolAddress, ZERO, E18, { value: E18 });
    await expect(owner.exec(lockerAddress, locker.interface.encodeFunctionData("claimRewards", [1])))
      .to.emit(locker, "PaidAsWeth").withArgs(ownerAddress, (E18 * 9n) / 10n);
    expect(await weth.balanceOf(ownerAddress)).to.equal((E18 * 9n) / 10n);
    expect(await ethers.provider.getBalance(ownerAddress)).to.equal(0n);

    // unlock: another 1 ETH of yield, the principal comes back and the second payout is WETH too
    await escrow.pay(poolAddress, ZERO, E18, { value: E18 });
    await time.increaseTo(unlockAt);
    const tx = await owner.exec(lockerAddress, locker.interface.encodeFunctionData("unlock", [1]));
    const receipt = await tx.wait();
    await expect(tx).to.emit(locker, "PaidAsWeth").withArgs(ownerAddress, (E18 * 9n) / 10n).and.to.emit(locker, "Unlocked");
    expect(await token.balanceOf(ownerAddress)).to.equal(10n * E18);
    expect(await weth.balanceOf(ownerAddress)).to.equal((E18 * 18n) / 10n);
    expect(await ethers.provider.getBalance(ownerAddress)).to.equal(0n);
    expect(receipt!.gasUsed).to.be.lessThan(1_000_000n); // the burn is capped at 300k, not the whole block
    expect(await ethers.provider.getBalance(feeWallet.address)).to.be.greaterThan(0n); // the fee leg was still paid
  });
});

