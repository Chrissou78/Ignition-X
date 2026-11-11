import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const ZERO = ethers.ZeroAddress;

describe("TokenLockerV2 — core", () => {
  describe("admin", () => {
    it("stores the wiring and refuses zero addresses", async () => {
      const ctx = await loadFixture(deployLocker);
      expect(await ctx.locker.feeRecipient()).to.equal(ctx.feeWallet.address);
      expect(await ctx.locker.weth()).to.equal(await ctx.weth.getAddress());
      expect(await ctx.locker.LOCK_FEE()).to.equal(LOCK_FEE);
      expect(await ctx.locker.FEE_BPS()).to.equal(1000n);
      const args = [ctx.deployer.address, ctx.feeWallet.address, ZERO, ZERO, ZERO, ZERO, ZERO, ZERO, LOCK_FEE];
      await expect(ethers.deployContract("TokenLockerV2", args)).to.be.revertedWithCustomError(ctx.locker, "ZeroAddress");
    });

    it("takes its fee from the constructor, and works on a chain without V1", async () => {
      const ctx = await loadFixture(deployLocker);
      const wiring = async () => [
        ctx.deployer.address, ctx.feeWallet.address, ZERO, await ctx.cloner.getAddress(), await ctx.stakingImpl.getAddress(),
        await ctx.weth.getAddress(), await ctx.v3pm.getAddress(), await ctx.v4pm.getAddress(),
      ];
      await expect(ethers.deployContract("TokenLockerV2", [...(await wiring()), 0n])).to.be.revertedWithCustomError(ctx.locker, "ZeroAmount");
      // No V1 factory, and a fee of 0.03 (HYPE on Elysium for 0.001 ETH's worth).
      const fee = 3n * 10n ** 16n;
      const noV1 = await ethers.deployContract("TokenLockerV2", [...(await wiring()), fee]);
      expect(await noV1.LOCK_FEE()).to.equal(fee);
      expect(await noV1.v1Factory()).to.equal(ZERO);
      // A plain lock looks the token up as a V1 launch first; with no V1 factory that lookup is skipped rather
      // than reverting on the zero address's empty answer.
      const unlockAt = (await time.latest()) + 3600;
      await ctx.token.connect(ctx.alice).approve(await noV1.getAddress(), ethers.MaxUint256);
      await expect(noV1.connect(ctx.alice).lock(ctx.token, 100n * E18, unlockAt, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(noV1, "IncorrectLockFee");
      await expect(() => noV1.connect(ctx.alice).lock(ctx.token, 100n * E18, unlockAt, ZERO, { value: fee }))
        .to.changeEtherBalance(ethers, ctx.feeWallet, fee);
    });

    it("only the owner sets the fee recipient, and ownership cannot be renounced", async () => {
      const ctx = await loadFixture(deployLocker);
      await expect(ctx.locker.connect(ctx.alice).setFeeRecipient(ctx.alice.address)).to.be.revertedWithCustomError(ctx.locker, "OwnableUnauthorizedAccount");
      await expect(ctx.locker.setFeeRecipient(ctx.bob.address)).to.emit(ctx.locker, "FeeRecipientUpdated").withArgs(ctx.bob.address);
      await expect(ctx.locker.renounceOwnership()).to.be.revertedWithCustomError(ctx.locker, "CannotRenounce");
    });

    it("hands ownership over in two steps", async () => {
      const ctx = await loadFixture(deployLocker);
      await ctx.locker.transferOwnership(ctx.bob.address);
      expect(await ctx.locker.owner()).to.equal(ctx.deployer.address);
      expect(await ctx.locker.pendingOwner()).to.equal(ctx.bob.address);
      await ctx.locker.connect(ctx.bob).acceptOwnership();
      expect(await ctx.locker.owner()).to.equal(ctx.bob.address);
    });

    it("refuses plain ETH", async () => {
      const ctx = await loadFixture(deployLocker);
      await expect(ctx.alice.sendTransaction({ to: ctx.lockerAddress, value: 1n })).to.be.revertedWithCustomError(ctx.locker, "UnexpectedEth");
    });
  });

  describe("plain locks", () => {
    it("charges exactly the fee, holds the tokens and records the lock", async () => {
      const ctx = await loadFixture(deployLocker);
      const unlockAt = (await now()) + 30 * DAY;
      await expect(ctx.locker.connect(ctx.alice).lock(await ctx.token.getAddress(), 100n * E18, unlockAt, ZERO, { value: LOCK_FEE - 1n }))
        .to.be.revertedWithCustomError(ctx.locker, "IncorrectLockFee");
      await expect(() => ctx.locker.connect(ctx.alice).lock(ctx.token, 100n * E18, unlockAt, ZERO, { value: LOCK_FEE }))
        .to.changeEtherBalance(ethers, ctx.feeWallet, LOCK_FEE);
      expect(await ctx.token.balanceOf(ctx.lockerAddress)).to.equal(100n * E18);
      const l = await ctx.locker.locks(1);
      expect(l.owner).to.equal(ctx.alice.address);
      expect(l.amount).to.equal(100n * E18);
      expect(l.unlockTime).to.equal(BigInt(unlockAt));
      const [kind, pool, total, currencies] = await ctx.locker.poolOf(ctx.token);
      expect(kind).to.equal(0n);
      expect(pool).to.equal(ZERO);
      expect(total).to.equal(100n * E18);
      expect([...currencies]).to.deep.equal([]);
    });

    it("refuses bad input", async () => {
      const ctx = await loadFixture(deployLocker);
      const t = (await now()) + DAY;
      await expect(ctx.locker.connect(ctx.alice).lock(ZERO, 1n, t, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "ZeroAddress");
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, 0n, t, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "ZeroAmount");
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, 1n, (await now()) - 1, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "UnlockInPast");
    });

    it("unlocks only for the owner, only after the date, only once", async () => {
      const ctx = await loadFixture(deployLocker);
      const unlockAt = (await now()) + 10 * DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 50n * E18, unlockAt, ZERO, { value: LOCK_FEE });
      await expect(ctx.locker.connect(ctx.alice).unlock(1)).to.be.revertedWithCustomError(ctx.locker, "StillLocked");
      await time.increaseTo(unlockAt);
      await expect(ctx.locker.connect(ctx.bob).unlock(1)).to.be.revertedWithCustomError(ctx.locker, "NotLockOwner");
      await expect(() => ctx.locker.connect(ctx.alice).unlock(1)).to.changeTokenBalance(ethers, ctx.token, ctx.alice, 50n * E18);
      await expect(ctx.locker.connect(ctx.alice).unlock(1)).to.be.revertedWithCustomError(ctx.locker, "AlreadyWithdrawn");
      await expect(ctx.locker.connect(ctx.alice).unlock(99)).to.be.revertedWithCustomError(ctx.locker, "LockNotFound");
      const [, , total] = await ctx.locker.poolOf(ctx.token);
      expect(total).to.equal(0n);
    });

    it("a plain lock has nothing to claim", async () => {
      const ctx = await loadFixture(deployLocker);
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, (await now()) + DAY, ZERO, { value: LOCK_FEE });
      await expect(ctx.locker.connect(ctx.alice).claimRewards(1)).to.be.revertedWithCustomError(ctx.locker, "NothingToClaim");
      const [currencies, net] = await ctx.locker.pendingRewards(1);
      expect([...currencies]).to.deep.equal([]);
      expect([...net]).to.deep.equal([]);
    });
  });

  describe("vesting", () => {
    it("splits into tranches, the last absorbing the remainder, for one fee", async () => {
      const ctx = await loadFixture(deployLocker);
      const first = (await now()) + 30 * DAY;
      await expect(() =>
        ctx.locker.connect(ctx.alice).lockVesting(ctx.token, 100n * E18 + 1n, first, 30 * DAY, 3, ZERO, { value: LOCK_FEE }),
      ).to.changeEtherBalance(ethers, ctx.feeWallet, LOCK_FEE);
      const ids = await ctx.locker.getScheduleLockIds(1);
      expect(ids.map(Number)).to.deep.equal([1, 2, 3]);
      const amounts = await Promise.all(ids.map(async (id: bigint) => (await ctx.locker.locks(id)).amount));
      const per = (100n * E18 + 1n) / 3n;
      expect(amounts).to.deep.equal([per, per, 100n * E18 + 1n - 2n * per]);
      expect((await ctx.locker.locks(3)).unlockTime).to.equal(BigInt(first + 60 * DAY));
      expect(await ctx.locker.lockScheduleId(2)).to.equal(1n);
      expect(await ctx.locker.nextScheduleId()).to.equal(2n);
    });

    it("refuses bad schedules", async () => {
      const ctx = await loadFixture(deployLocker);
      const first = (await now()) + DAY;
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, E18, first, DAY, 0, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "InvalidTrancheCount");
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, E18, first, DAY, 61, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "InvalidTrancheCount");
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, E18, first, 0, 2, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "ZeroInterval");
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, 2n, first, DAY, 3, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "AmountTooSmall");
    });

    it("each tranche unlocks on its own date", async () => {
      const ctx = await loadFixture(deployLocker);
      const first = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lockVesting(ctx.token, 90n * E18, first, DAY, 3, ZERO, { value: LOCK_FEE });
      await time.increaseTo(first);
      await ctx.locker.connect(ctx.alice).unlock(1);
      await expect(ctx.locker.connect(ctx.alice).unlock(2)).to.be.revertedWithCustomError(ctx.locker, "StillLocked");
      await time.increaseTo(first + DAY);
      await expect(() => ctx.locker.connect(ctx.alice).unlock(2)).to.changeTokenBalance(ethers, ctx.token, ctx.alice, 30n * E18);
    });
  });
});
