import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now, type LockerCtx } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const ZERO = ethers.ZeroAddress;
const POOL_ID = "0x" + "11".repeat(32);

async function v1Pool(ctx: LockerCtx) {
  const pool = await ethers.deployContract("MockV1StakingPool", [await ctx.token.getAddress(), await ctx.weth.getAddress()]);
  await ctx.v1Factory.setPool(ctx.token, pool);
  return pool;
}

/// A real StakingPoolV2 clone for `ctx.token`, made by TestCloner (the V2 "factory" the locker trusts).
async function v2Pool(ctx: LockerCtx, rewardCurrency: string, stakingToken?: string) {
  const data = ctx.stakingImpl.interface.encodeFunctionData("initialize", [stakingToken ?? (await ctx.token.getAddress()), rewardCurrency, POOL_ID]);
  const tx = await ctx.cloner.clone(ctx.stakingImpl, data);
  const ev = (await tx.wait()).logs.map((l: any) => ctx.cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned");
  return ethers.getContractAt("StakingPoolV2", ev.args.clone);
}

async function fundV1(ctx: LockerCtx, pool: any, wethAmt: bigint, tokenAmt: bigint) {
  await ctx.weth.mint(ctx.deployer.address, wethAmt);
  await ctx.token.mint(ctx.deployer.address, tokenAmt);
  await ctx.weth.approve(pool, wethAmt);
  await ctx.token.approve(pool, tokenAmt);
  await pool.notifyReward(wethAmt, tokenAmt);
}

describe("TokenLockerV2 — pools and yield", () => {
  describe("pool selection", () => {
    it("finds a V1 pool itself and ignores the caller's pool argument", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, 10n * E18, (await now()) + DAY, ctx.outsider.address, { value: LOCK_FEE }))
        .to.emit(ctx.locker, "PoolSet").withArgs(await ctx.token.getAddress(), 1, await pool.getAddress());
      const [kind, p, total, currencies] = await ctx.locker.poolOf(ctx.token);
      expect([kind, p, total]).to.deep.equal([1n, await pool.getAddress(), 10n * E18]);
      expect([...currencies]).to.deep.equal([await ctx.weth.getAddress(), await ctx.token.getAddress()]);
      expect(await pool.staked(ctx.lockerAddress)).to.equal(10n * E18);
    });

    it("a V1 factory answer whose pool stakes another token is a plain hold", async () => {
      const ctx = await loadFixture(deployLocker);
      const other = await ethers.deployContract("MockERC20", ["Other", "OT"]);
      const wrong = await ethers.deployContract("MockV1StakingPool", [await other.getAddress(), await ctx.weth.getAddress()]);
      await ctx.v1Factory.setPool(ctx.token, wrong);
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, (await now()) + DAY, ZERO, { value: LOCK_FEE });
      const [kind] = await ctx.locker.poolOf(ctx.token);
      expect(kind).to.equal(0n);
    });

    it("accepts a genuine V2 clone and reads its reward currency", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 5n * E18, (await now()) + DAY, pool, { value: LOCK_FEE });
      const [kind, p, , currencies] = await ctx.locker.poolOf(ctx.token);
      expect([kind, p]).to.deep.equal([2n, await pool.getAddress()]);
      expect([...currencies]).to.deep.equal([ZERO]);
      expect(await pool.balanceOf(ctx.lockerAddress)).to.equal(5n * E18);
    });

    it("refuses a fake pool, a clone staking another token, and a clone of another implementation", async () => {
      const ctx = await loadFixture(deployLocker);
      const t = (await now()) + DAY;
      const fake = await ethers.deployContract("MockV1StakingPool", [await ctx.token.getAddress(), await ctx.weth.getAddress()]);
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, fake, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "NotOurPool");
      const other = await ethers.deployContract("MockERC20", ["Other", "OT"]);
      const foreign = await v2Pool(ctx, ZERO, await other.getAddress());
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, foreign, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "NotOurPool");
      const otherImpl = await ethers.deployContract("StakingPoolV2", [await ctx.cloner.getAddress(), await ctx.escrow.getAddress()]);
      const data = otherImpl.interface.encodeFunctionData("initialize", [await ctx.token.getAddress(), ZERO, POOL_ID]);
      const rec = await (await ctx.cloner.clone(otherImpl, data)).wait();
      const lookalike = rec.logs.map((l: any) => ctx.cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned").args.clone;
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, lookalike, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "NotOurPool");
    });

    it("locks made before a pool was known join it when it is wired, and the pool is then fixed", async () => {
      const ctx = await loadFixture(deployLocker);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 3n * E18, t, ZERO, { value: LOCK_FEE });
      const pool = await v2Pool(ctx, ZERO);
      await ctx.locker.connect(ctx.bob).lock(ctx.token, 2n * E18, t, pool, { value: LOCK_FEE });
      expect(await pool.balanceOf(ctx.lockerAddress)).to.equal(5n * E18);
      const second = await v2Pool(ctx, ZERO);
      await ctx.locker.connect(ctx.bob).lock(ctx.token, E18, t, second, { value: LOCK_FEE });
      expect(await second.balanceOf(ctx.lockerAddress)).to.equal(0n);
      expect(await pool.balanceOf(ctx.lockerAddress)).to.equal(6n * E18);
    });
  });

  describe("V1 yield (WETH and the token)", () => {
    it("shares yield by amount and time, charges 10%, and pays the rest", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      const t = (await now()) + 10 * DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 30n * E18, t, ZERO, { value: LOCK_FEE });
      await ctx.locker.connect(ctx.bob).lock(ctx.token, 10n * E18, t, ZERO, { value: LOCK_FEE });
      await fundV1(ctx, pool, 4n * E18, 8n * E18);
      const [, net] = await ctx.locker.pendingRewards(1);
      expect([...net]).to.deep.equal([(3n * E18 * 9n) / 10n, (6n * E18 * 9n) / 10n]);
      await expect(ctx.locker.connect(ctx.alice).claimRewards(1)).to.emit(ctx.locker, "RewardsClaimed");
      expect(await ctx.weth.balanceOf(ctx.alice.address)).to.equal((3n * E18 * 9n) / 10n);
      expect(await ctx.weth.balanceOf(ctx.feeWallet.address)).to.equal((3n * E18) / 10n);
      await expect(ctx.locker.connect(ctx.alice).claimRewards(1)).to.be.revertedWithCustomError(ctx.locker, "NothingToClaim");
      await time.increaseTo(t);
      const before = await ctx.token.balanceOf(ctx.bob.address);
      await ctx.locker.connect(ctx.bob).unlock(2);
      expect((await ctx.token.balanceOf(ctx.bob.address)) - before).to.equal(10n * E18 + (2n * E18 * 9n) / 10n);
      expect(await ctx.weth.balanceOf(ctx.bob.address)).to.equal((E18 * 9n) / 10n);
    });

    it("a lock made after a reward gets none of it", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, ZERO, { value: LOCK_FEE });
      await fundV1(ctx, pool, E18, 0n);
      await ctx.locker.connect(ctx.bob).lock(ctx.token, E18, t, ZERO, { value: LOCK_FEE });
      const [, netBob] = await ctx.locker.pendingRewards(2);
      expect([...netBob]).to.deep.equal([0n, 0n]);
      const [, netAlice] = await ctx.locker.pendingRewards(1);
      expect(netAlice[0]).to.equal((E18 * 9n) / 10n);
    });

    it("a pool whose claim reverts never blocks an unlock", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 7n * E18, t, ZERO, { value: LOCK_FEE });
      await fundV1(ctx, pool, E18, 0n);
      await pool.setBroken(true);
      await time.increaseTo(t);
      await expect(ctx.locker.connect(ctx.alice).unlock(1)).to.emit(ctx.locker, "HarvestSkipped");
      expect(await ctx.token.balanceOf(ctx.alice.address)).to.equal(1_000_000n * E18);
    });
  });

  describe("V2 yield (pair currency)", () => {
    it("native ETH rewards are measured, shared and paid as ETH", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 3n * E18, t, pool, { value: LOCK_FEE });
      await ctx.locker.connect(ctx.bob).lock(ctx.token, E18, t, pool, { value: LOCK_FEE });
      await ctx.escrow.pay(pool, ZERO, 4n * E18, { value: 4n * E18 });
      const [currencies, net] = await ctx.locker.pendingRewards(1);
      expect([...currencies]).to.deep.equal([ZERO]);
      expect([...net]).to.deep.equal([(3n * E18 * 9n) / 10n]);
      await expect(() => ctx.locker.connect(ctx.alice).claimRewards(1)).to.changeEtherBalances(
        ethers,
        // The harvest brings 4 ETH in (both locks' share); the claim sends 0.3 + 2.7 out: the locker nets +1.
        [ctx.feeWallet, ctx.lockerAddress],
        [(3n * E18) / 10n, E18],
      );
    });

    it("ERC-20 rewards (USDG) are paid in USDG", async () => {
      const ctx = await loadFixture(deployLocker);
      const usdg = await ctx.usdg.getAddress();
      const pool = await v2Pool(ctx, usdg);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, pool, { value: LOCK_FEE });
      await ctx.usdg.mint(ctx.deployer.address, 1_000_000n);
      await ctx.usdg.approve(ctx.escrow, 1_000_000n);
      await ctx.escrow.pay(pool, usdg, 1_000_000n);
      await time.increaseTo(t);
      await ctx.locker.connect(ctx.alice).unlock(1);
      expect(await ctx.usdg.balanceOf(ctx.alice.address)).to.equal(900_000n);
      expect(await ctx.usdg.balanceOf(ctx.feeWallet.address)).to.equal(100_000n);
    });

    it("an owner that refuses ETH is paid in WETH", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      const owner = await ethers.deployContract("LockerCaller");
      await ctx.token.mint(owner, 10n * E18);
      await owner.approve(ctx.token, ctx.lockerAddress, ethers.MaxUint256);
      const t = (await now()) + DAY;
      const data = ctx.locker.interface.encodeFunctionData("lock", [await ctx.token.getAddress(), 2n * E18, t, await pool.getAddress()]);
      await owner.exec(ctx.lockerAddress, data, { value: LOCK_FEE });
      await ctx.escrow.pay(pool, ZERO, E18, { value: E18 });
      await owner.setRefuseEth(true);
      await expect(owner.exec(ctx.lockerAddress, ctx.locker.interface.encodeFunctionData("claimRewards", [1]))).to.emit(ctx.locker, "PaidAsWeth");
      expect(await ctx.weth.balanceOf(await owner.getAddress())).to.equal((E18 * 9n) / 10n);
    });

    it("a pool that refuses to stake (payout pending) makes the lock revert, never a split hold", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      await ctx.escrow.setPendingStakers(1n);
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, (await now()) + DAY, pool, { value: LOCK_FEE }))
        .to.be.revertedWithCustomError(pool, "StakersPayoutPending");
    });

    it("a reverting escrow distribution never blocks unlock", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, pool, { value: LOCK_FEE });
      await ctx.escrow.setDistributeReverts(true);
      await time.increaseTo(t);
      await expect(() => ctx.locker.connect(ctx.alice).unlock(1)).to.changeTokenBalance(ethers, ctx.token, ctx.alice, E18);
    });
  });
});
