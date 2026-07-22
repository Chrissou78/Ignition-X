import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

const TWAP_WINDOW = 10 * 60; // seconds
const BONUS_LOCK_DURATION = 7 * 24 * 60 * 60; // seconds

async function deployFixture() {
  const [owner, treasury, feeder, alice, bob] = await ethers.getSigners();

  const MockERC20 = await ethers.getContractFactory("MockERC20");
  const stakingToken = await MockERC20.deploy("Project", "PRJ");
  const weth = await MockERC20.deploy("Wrapped Ether", "WETH");

  // Initial tick chosen so 1 WETH ~= 1000 PRJ, purely arbitrary for test math.
  const MockPool = await ethers.getContractFactory("MockUniswapV3Pool");
  const pool = await MockPool.deploy(69080); // ~ln(1000)/ln(1.0001)

  const StakingPool = await ethers.getContractFactory("StakingPool");
  const stakingPool = await StakingPool.deploy(
    await stakingToken.getAddress(),
    await weth.getAddress(),
    await pool.getAddress(),
    treasury.address,
    owner.address
  );

  await stakingPool.connect(owner).setFeeder(feeder.address, true);

  // Fund feeder and let it pull via notifyReward's transferFrom.
  await stakingToken.mint(feeder.address, ethers.parseEther("1000000"));
  await weth.mint(feeder.address, ethers.parseEther("1000000"));
  await stakingToken.connect(feeder).approve(await stakingPool.getAddress(), ethers.MaxUint256);
  await weth.connect(feeder).approve(await stakingPool.getAddress(), ethers.MaxUint256);

  // Fund stakers with the project token to stake.
  await stakingToken.mint(alice.address, ethers.parseEther("10000"));
  await stakingToken.mint(bob.address, ethers.parseEther("10000"));
  await stakingToken.connect(alice).approve(await stakingPool.getAddress(), ethers.MaxUint256);
  await stakingToken.connect(bob).approve(await stakingPool.getAddress(), ethers.MaxUint256);

  return { owner, treasury, feeder, alice, bob, stakingToken, weth, pool, stakingPool };
}

// Advances the mock pool past a stable TWAP window at the given tick,
// so OracleLibrary.consult returns exactly that tick with no interpolation.
async function stabilizeTickAndWait(pool: any, tick: number) {
  await pool.setTick(tick);
  await time.increase(TWAP_WINDOW + 60);
}

describe("StakingPool", function () {
  describe("staking and reward accrual", function () {
    it("splits an incoming token reward 50/50 between stakers and bonus reserve by default", async function () {
      const { feeder, alice, stakingPool } = await loadFixture(deployFixture);

      await stakingPool.connect(alice).stake(ethers.parseEther("100"));

      const wethIn = ethers.parseEther("10");
      const tokenIn = ethers.parseEther("200");
      await stakingPool.connect(feeder).notifyReward(wethIn, tokenIn);

      expect(await stakingPool.bonusReserve()).to.equal(tokenIn / 2n);

      const [pendingWeth, pendingToken] = await stakingPool.pendingRewards(alice.address);
      expect(pendingWeth).to.equal(wethIn); // alice is sole staker, gets 100%
      expect(pendingToken).to.equal(tokenIn / 2n);
    });

    it("splits rewards proportionally between two stakers by stake size", async function () {
      const { feeder, alice, bob, stakingPool } = await loadFixture(deployFixture);

      await stakingPool.connect(alice).stake(ethers.parseEther("300")); // 75% of pool
      await stakingPool.connect(bob).stake(ethers.parseEther("100"));  // 25% of pool

      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("8"), ethers.parseEther("400"));

      const [aliceWeth, aliceToken] = await stakingPool.pendingRewards(alice.address);
      const [bobWeth, bobToken] = await stakingPool.pendingRewards(bob.address);

      expect(aliceWeth).to.equal(ethers.parseEther("6"));   // 75% of 8
      expect(bobWeth).to.equal(ethers.parseEther("2"));     // 25% of 8
      expect(aliceToken).to.equal(ethers.parseEther("150")); // 75% of (400/2)
      expect(bobToken).to.equal(ethers.parseEther("50"));    // 25% of (400/2)
    });

    it("sends rewards straight to treasury when nobody has staked yet, instead of queuing them", async function () {
      const { feeder, alice, treasury, stakingToken, weth, stakingPool } = await loadFixture(deployFixture);

      const treasuryWethBefore = await weth.balanceOf(treasury.address);
      const treasuryTokenBefore = await stakingToken.balanceOf(treasury.address);

      await expect(stakingPool.connect(feeder).notifyReward(ethers.parseEther("5"), ethers.parseEther("100")))
        .to.emit(stakingPool, "RewardSentToTreasury")
        .withArgs(ethers.parseEther("5"), ethers.parseEther("100"));

      expect(await weth.balanceOf(treasury.address)).to.equal(treasuryWethBefore + ethers.parseEther("5"));
      expect(await stakingToken.balanceOf(treasury.address)).to.equal(treasuryTokenBefore + ethers.parseEther("100"));
      expect(await stakingPool.bonusReserve()).to.equal(0);

      // A later staker starts from zero — nothing was queued for them to capture.
      await stakingPool.connect(alice).stake(ethers.parseEther("1"));
      const [pendingWeth, pendingToken] = await stakingPool.pendingRewards(alice.address);
      expect(pendingWeth).to.equal(0);
      expect(pendingToken).to.equal(0);
    });

    it("pays out claim() correctly and zeroes pending balances", async function () {
      const { feeder, alice, stakingToken, weth, stakingPool } = await loadFixture(deployFixture);

      await stakingPool.connect(alice).stake(ethers.parseEther("100"));
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("4"), ethers.parseEther("60"));

      const wethBefore = await weth.balanceOf(alice.address);
      const tokenBefore = await stakingToken.balanceOf(alice.address);

      await stakingPool.connect(alice).claim();

      expect(await weth.balanceOf(alice.address)).to.equal(wethBefore + ethers.parseEther("4"));
      expect(await stakingToken.balanceOf(alice.address)).to.equal(tokenBefore + ethers.parseEther("30"));

      const [pendingWeth, pendingToken] = await stakingPool.pendingRewards(alice.address);
      expect(pendingWeth).to.equal(0);
      expect(pendingToken).to.equal(0);
    });

    it("reverts claim() when there is nothing pending", async function () {
      const { alice, stakingPool } = await loadFixture(deployFixture);
      await stakingPool.connect(alice).stake(ethers.parseEther("10"));
      await expect(stakingPool.connect(alice).claim()).to.be.revertedWithCustomError(stakingPool, "NothingToClaim");
    });
  });

  describe("unstaking", function () {
    it("allows unstaking free (non-locked) balance", async function () {
      const { alice, stakingToken, stakingPool } = await loadFixture(deployFixture);
      await stakingPool.connect(alice).stake(ethers.parseEther("100"));

      const before = await stakingToken.balanceOf(alice.address);
      await stakingPool.connect(alice).unstake(ethers.parseEther("40"));
      expect(await stakingToken.balanceOf(alice.address)).to.equal(before + ethers.parseEther("40"));
    });

    it("reverts if trying to unstake more than the free (unlocked) balance", async function () {
      const { alice, stakingPool } = await loadFixture(deployFixture);
      await stakingPool.connect(alice).stake(ethers.parseEther("50"));
      await expect(
        stakingPool.connect(alice).unstake(ethers.parseEther("51"))
      ).to.be.revertedWithCustomError(stakingPool, "InsufficientBalance");
    });
  });

  describe("bonus conversion", function () {
    it("quotes bonus tokens at exactly 10% above the TWAP price", async function () {
      const { pool, stakingPool } = await loadFixture(deployFixture);

      // tick 0 => 1:1 price for simplicity of hand-checking the math.
      await stabilizeTickAndWait(pool, 0);

      const wethIn = ethers.parseEther("1");
      const quoted = await stakingPool.quoteBonusTokens(wethIn);
      // fair = 1 WETH worth of tokens at 1:1 = 1 token; +10% bonus = 1.1 tokens
      expect(quoted).to.equal(ethers.parseEther("1.1"));
    });

    it("lets a staker convert pending WETH reward into bonus tokens, auto-restaked and locked", async function () {
      const { feeder, alice, weth, treasury, pool, stakingPool } = await loadFixture(deployFixture);

      await stabilizeTickAndWait(pool, 0);
      await stakingPool.connect(alice).stake(ethers.parseEther("100"));
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), ethers.parseEther("1000"));

      const treasuryBefore = await weth.balanceOf(treasury.address);
      const stakeBefore = (await stakingPool.userInfo(alice.address)).staked;

      const wethToConvert = ethers.parseEther("2");
      const expectedTokensOut = ethers.parseEther("2.2"); // 2 * 1.10 at 1:1 TWAP

      await expect(stakingPool.connect(alice).convertToBonus(wethToConvert))
        .to.emit(stakingPool, "BonusConverted");

      expect(await weth.balanceOf(treasury.address)).to.equal(treasuryBefore + wethToConvert);

      const stakeAfter = (await stakingPool.userInfo(alice.address)).staked;
      expect(stakeAfter).to.equal(stakeBefore + expectedTokensOut);

      // Bonus tokens are locked — free balance excludes them.
      const free = await stakingPool.freeBalance(alice.address);
      expect(free).to.equal(stakeBefore); // original stake still free, bonus portion locked

      const [pendingWeth] = await stakingPool.pendingRewards(alice.address);
      expect(pendingWeth).to.equal(ethers.parseEther("8")); // 10 - 2 converted
    });

    it("reverts if the conversion amount exceeds the staker's pending WETH", async function () {
      const { feeder, alice, pool, stakingPool } = await loadFixture(deployFixture);
      await stabilizeTickAndWait(pool, 0);
      await stakingPool.connect(alice).stake(ethers.parseEther("100"));
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("1"), ethers.parseEther("100"));

      await expect(
        stakingPool.connect(alice).convertToBonus(ethers.parseEther("2"))
      ).to.be.revertedWithCustomError(stakingPool, "InsufficientBalance");
    });

    it("reverts if the bonus reserve cannot cover the requested conversion", async function () {
      const { feeder, alice, pool, stakingPool } = await loadFixture(deployFixture);
      await stabilizeTickAndWait(pool, 0);
      await stakingPool.connect(alice).stake(ethers.parseEther("100"));
      // Tiny token reward -> tiny bonus reserve, large WETH reward available to convert.
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("100"), ethers.parseEther("0.01"));

      await expect(
        stakingPool.connect(alice).convertToBonus(ethers.parseEther("50"))
      ).to.be.revertedWithCustomError(stakingPool, "BonusReserveInsufficient");
    });

    it("unlocks bonus-converted tokens for unstaking only after the 7 day lock elapses", async function () {
      const { feeder, alice, pool, stakingPool } = await loadFixture(deployFixture);
      await stabilizeTickAndWait(pool, 0);
      await stakingPool.connect(alice).stake(ethers.parseEther("100"));
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), ethers.parseEther("1000"));

      await stakingPool.connect(alice).convertToBonus(ethers.parseEther("2"));

      const totalStaked = (await stakingPool.userInfo(alice.address)).staked;
      const free = await stakingPool.freeBalance(alice.address);
      const locked = totalStaked - free;
      expect(locked).to.be.gt(0);

      // Can't unstake the locked portion yet.
      await expect(stakingPool.connect(alice).unstake(totalStaked)).to.be.revertedWithCustomError(
        stakingPool,
        "InsufficientBalance"
      );

      await time.increase(BONUS_LOCK_DURATION + 1);

      // Now the full balance, including the former bonus tokens, is unstakeable.
      await expect(stakingPool.connect(alice).unstake(totalStaked)).to.not.be.revert(ethers);
    });
  });

  describe("admin controls and anti-rug ceiling", function () {
    it("allows the owner to adjust the staker/bonus split within the cap", async function () {
      const { owner, stakingPool } = await loadFixture(deployFixture);
      await expect(stakingPool.connect(owner).setTokenSplit(6000, 4000)).to.not.be.revert(ethers);
      expect(await stakingPool.stakerShareBps()).to.equal(6000);
      expect(await stakingPool.bonusReserveBps()).to.equal(4000);
    });

    it("reverts if bonusReserveBps exceeds the hardcoded 50% ceiling", async function () {
      const { owner, stakingPool } = await loadFixture(deployFixture);
      await expect(
        stakingPool.connect(owner).setTokenSplit(4999, 5001)
      ).to.be.revertedWithCustomError(stakingPool, "BonusShareTooHigh");
    });

    it("reverts setTokenSplit if the two values don't sum to 10000", async function () {
      const { owner, stakingPool } = await loadFixture(deployFixture);
      await expect(stakingPool.connect(owner).setTokenSplit(4000, 4000)).to.be.revertedWithCustomError(
        stakingPool,
        "InvalidBps"
      );
    });

    it("prevents non-owner from calling admin functions", async function () {
      const { alice, stakingPool } = await loadFixture(deployFixture);
      await expect(stakingPool.connect(alice).setTreasury(alice.address)).to.be.revert(ethers);
    });

    it("refuses to rescue the staking token or WETH itself", async function () {
      const { owner, alice, stakingToken, stakingPool } = await loadFixture(deployFixture);
      await expect(
        stakingPool.connect(owner).rescueForeignToken(await stakingToken.getAddress(), alice.address, 1)
      ).to.be.revert(ethers);
    });
  });

  describe("auto-harvest reentrancy safety", function () {
    it("survives a stake() call that triggers a real reentrant callback via FeeLocker", async function () {
      const { owner, alice, treasury, stakingToken, weth, stakingPool } = await loadFixture(deployFixture);

      const MockFeeLocker = await ethers.getContractFactory("MockFeeLocker");
      const feeLocker = await MockFeeLocker.deploy();
      await feeLocker.setStakingPool(await stakingPool.getAddress());

      await stakingPool.connect(owner).initialize(await feeLocker.getAddress(), 1);

      // Fund the mock FeeLocker so its collectAndDistribute has something to push.
      await stakingToken.mint(await feeLocker.getAddress(), ethers.parseEther("500"));
      await weth.mint(await feeLocker.getAddress(), ethers.parseEther("5"));
      await feeLocker.queueReward(ethers.parseEther("5"), ethers.parseEther("500"));

      const treasuryWethBefore = await weth.balanceOf(treasury.address);
      const treasuryTokenBefore = await stakingToken.balanceOf(treasury.address);

      // This is alice's first stake, so at the instant the reentrant harvest
      // fires (before totalStaked is bumped), totalStaked is still 0 — the
      // harvested reward is routed to treasury rather than credited to her,
      // same as any other notifyReward that lands with nobody staked yet.
      await stakingPool.connect(alice).stake(ethers.parseEther("10"));

      const [pendingWeth, pendingToken] = await stakingPool.pendingRewards(alice.address);
      expect(pendingWeth).to.equal(0);
      expect(pendingToken).to.equal(0);
      expect(await weth.balanceOf(treasury.address)).to.equal(treasuryWethBefore + ethers.parseEther("5"));
      expect(await stakingToken.balanceOf(treasury.address)).to.equal(treasuryTokenBefore + ethers.parseEther("500"));
    });

    it("does not block claim() even if the harvest callback has nothing to distribute", async function () {
      const { owner, alice, stakingPool } = await loadFixture(deployFixture);

      const MockFeeLocker = await ethers.getContractFactory("MockFeeLocker");
      const feeLocker = await MockFeeLocker.deploy();
      await feeLocker.setStakingPool(await stakingPool.getAddress());
      await stakingPool.connect(owner).initialize(await feeLocker.getAddress(), 1);

      await stakingPool.connect(alice).stake(ethers.parseEther("10"));
      await expect(stakingPool.connect(alice).claim()).to.be.revertedWithCustomError(
        stakingPool,
        "NothingToClaim"
      ); // no reward queued, but no revert from the harvest attempt itself
    });

    it("reverts initialize() if called twice", async function () {
      const { owner, stakingPool } = await loadFixture(deployFixture);
      const MockFeeLocker = await ethers.getContractFactory("MockFeeLocker");
      const feeLocker = await MockFeeLocker.deploy();

      await stakingPool.connect(owner).initialize(await feeLocker.getAddress(), 1);
      await expect(
        stakingPool.connect(owner).initialize(await feeLocker.getAddress(), 2)
      ).to.be.revertedWithCustomError(stakingPool, "AlreadyInitialized");
    });
  });

  describe("behavior under changed token split", function () {
  it("applies a newly-set stakerShare/bonusReserve split on the next notifyReward", async function () {
    const { owner, feeder, alice, stakingPool } = await loadFixture(deployFixture);
    await stakingPool.connect(alice).stake(ethers.parseEther("100"));

    await stakingPool.connect(feeder).notifyReward(0, ethers.parseEther("100"));
    expect(await stakingPool.bonusReserve()).to.equal(ethers.parseEther("50")); // default 50/50

    await stakingPool.connect(owner).setTokenSplit(8000, 2000); // 80% staker / 20% bonus
    await stakingPool.connect(feeder).notifyReward(0, ethers.parseEther("100"));

    // bonusReserve grows by only 20 this time, not another 50.
    expect(await stakingPool.bonusReserve()).to.equal(ethers.parseEther("50") + ethers.parseEther("20"));

    const [, pendingToken] = await stakingPool.pendingRewards(alice.address);
    expect(pendingToken).to.equal(ethers.parseEther("50") + ethers.parseEther("80"));
  });

  it("does not retroactively change bonusReserve already accumulated before the split changed", async function () {
    const { owner, feeder, alice, stakingPool } = await loadFixture(deployFixture);
    await stakingPool.connect(alice).stake(ethers.parseEther("100"));
    await stakingPool.connect(feeder).notifyReward(0, ethers.parseEther("100"));
    const reserveBefore = await stakingPool.bonusReserve();

    await stakingPool.connect(owner).setTokenSplit(10000, 0); // 100% staker, 0% bonus going forward
    expect(await stakingPool.bonusReserve()).to.equal(reserveBefore); // untouched by the setter itself

    await stakingPool.connect(feeder).notifyReward(0, ethers.parseEther("100"));
    expect(await stakingPool.bonusReserve()).to.equal(reserveBefore); // no new bonus added at 0%
  });
});

describe("lock-array growth under repeated bonus conversions", function () {
  it("accumulates ~50 lock entries correctly and stays gas-bounded on sweep", async function () {
    this.timeout(120_000);
    const { feeder, alice, pool, stakingPool } = await loadFixture(deployFixture);

    await stabilizeTickAndWait(pool, 0);
    await stakingPool.connect(alice).stake(ethers.parseEther("10000"));

    const CYCLES = 50;
    for (let i = 0; i < CYCLES; i++) {
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("1"), ethers.parseEther("100"));
      await stakingPool.connect(alice).convertToBonus(ethers.parseEther("0.5"));
    }

    const locks = await stakingPool.getLocks(alice.address);
    expect(locks.length).to.equal(CYCLES);

    // Nothing should be free yet — all 50 conversions are still within the 7 day lock.
    const totalStakedBefore = (await stakingPool.userInfo(alice.address)).staked;
    const freeBefore = await stakingPool.freeBalance(alice.address);
    expect(freeBefore).to.equal(ethers.parseEther("10000")); // only the original stake is free

    // Jump past every lock's expiry at once.
    await time.increase(BONUS_LOCK_DURATION + 1);

    // A single unstake() call should sweep all 50 expired entries in one tx
    // without running out of gas, and advance lockHead to the array length.
    const tx = await stakingPool.connect(alice).unstake(totalStakedBefore);
    const receipt = await tx.wait();
    expect(receipt?.status).to.equal(1);

    expect(await stakingPool.lockHead(alice.address)).to.equal(CYCLES);
    expect(await stakingPool.freeBalance(alice.address)).to.equal(0);

    // Gas sanity check: sweeping 50 entries plus a normal unstake shouldn't
    // balloon into the millions — flags a regression if the loop stops
    // being roughly linear.
    expect(receipt!.gasUsed).to.be.lt(2_000_000n);
  });

  it("sweeps only newly-expired entries on each call, leaving lockHead correct mid-way", async function () {
    const { feeder, alice, pool, stakingPool } = await loadFixture(deployFixture);
    await stabilizeTickAndWait(pool, 0);
    await stakingPool.connect(alice).stake(ethers.parseEther("1000"));

    // Three conversions spaced far enough apart that they expire on different days.
    await stakingPool.connect(feeder).notifyReward(ethers.parseEther("1"), ethers.parseEther("100"));
    await stakingPool.connect(alice).convertToBonus(ethers.parseEther("0.1")); // lock #0

    await time.increase(3 * 24 * 60 * 60); // +3 days
    await stakingPool.connect(feeder).notifyReward(ethers.parseEther("1"), ethers.parseEther("100"));
    await stakingPool.connect(alice).convertToBonus(ethers.parseEther("0.1")); // lock #1

    await time.increase(3 * 24 * 60 * 60); // +3 days (lock #0 now 6 days old, still locked)
    await stakingPool.connect(feeder).notifyReward(ethers.parseEther("1"), ethers.parseEther("100"));
    await stakingPool.connect(alice).convertToBonus(ethers.parseEther("0.1")); // lock #2

    await time.increase(2 * 24 * 60 * 60); // lock #0 (7d old) now expired; #1 and #2 are not
    await stakingPool.connect(alice).unstake(ethers.parseEther("1")); // trigger sweep of just #0

    expect(await stakingPool.lockHead(alice.address)).to.equal(1);
  });
});
});
