import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture } = networkHelpers;

const NFT_TOKEN_ID = 100;
const POSITION_ID = 1;

async function deployFixture() {
  const [admin, platformRecipient, alice, other, stakingTreasury] = await ethers.getSigners();

  const MockERC20 = await ethers.getContractFactory("MockERC20");
  const projectToken = await MockERC20.deploy("Project", "PRJ");
  const weth = await MockERC20.deploy("Wrapped Ether", "WETH");

  const MockPositionManager = await ethers.getContractFactory("MockPositionManager");
  const positionManager = await MockPositionManager.deploy();

  const FeeLocker = await ethers.getContractFactory("FeeLocker");
  const feeLocker = await FeeLocker.deploy(
    await positionManager.getAddress(),
    platformRecipient.address,
    admin.address
  );

  // Dummy pool — FeeLocker/StakingPool.notifyReward doesn't touch TWAP logic,
  // only convertToBonus does, which these tests never call.
  const MockPool = await ethers.getContractFactory("MockUniswapV3Pool");
  const dummyPool = await MockPool.deploy(0);

  const StakingPool = await ethers.getContractFactory("StakingPool");
  const stakingPool = await StakingPool.deploy(
    await projectToken.getAddress(),
    await weth.getAddress(),
    await dummyPool.getAddress(),
    stakingTreasury.address, // distinct from platformRecipient: these tests never stake,
                              // so the staking-side amount always reroutes here now
    admin.address
  );
  await stakingPool.connect(admin).setFeeder(await feeLocker.getAddress(), true);

  return {
    admin,
    platformRecipient,
    alice,
    other,
    stakingTreasury,
    projectToken,
    weth,
    positionManager,
    feeLocker,
    stakingPool,
  };
}

// Registers a position with a given token0/token1 ordering and loads the
// position manager with the fees it should hand out on the next collect().
async function setUpPosition(
  ctx: any,
  token0IsProject: boolean,
  grossTokenAmount: bigint,
  grossWethAmount: bigint
) {
  const { admin, feeLocker, positionManager, projectToken, weth, stakingPool } = ctx;

  const token0 = token0IsProject ? await projectToken.getAddress() : await weth.getAddress();
  const token1 = token0IsProject ? await weth.getAddress() : await projectToken.getAddress();
  await positionManager.setPosition(NFT_TOKEN_ID, token0, token1);

  const amount0 = token0IsProject ? grossTokenAmount : grossWethAmount;
  const amount1 = token0IsProject ? grossWethAmount : grossTokenAmount;
  await positionManager.setCollectable(NFT_TOKEN_ID, amount0, amount1);

  // The mock position manager transfers real balances out on collect(), so
  // it must actually hold the tokens it's about to hand out.
  await projectToken.mint(await positionManager.getAddress(), grossTokenAmount);
  await weth.mint(await positionManager.getAddress(), grossWethAmount);

  await feeLocker
    .connect(admin)
    .registerPosition(
      POSITION_ID,
      NFT_TOKEN_ID,
      await projectToken.getAddress(),
      await weth.getAddress(),
      await stakingPool.getAddress()
    );
}

describe("FeeLocker", function () {
  describe("registerPosition", function () {
    it("reverts if called by a non-owner", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.feeLocker
          .connect(ctx.alice)
          .registerPosition(
            POSITION_ID,
            NFT_TOKEN_ID,
            await ctx.projectToken.getAddress(),
            await ctx.weth.getAddress(),
            await ctx.stakingPool.getAddress()
          )
      ).to.be.revert(ethers);
    });

    it("reverts if stakingPool is the zero address", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.feeLocker
          .connect(ctx.admin)
          .registerPosition(
            POSITION_ID,
            NFT_TOKEN_ID,
            await ctx.projectToken.getAddress(),
            await ctx.weth.getAddress(),
            ethers.ZeroAddress
          )
      ).to.be.revertedWithCustomError(ctx.feeLocker, "ZeroAddress");
    });
  });

  describe("collectAndDistribute — fee split math", function () {
    it("splits fees correctly when projectToken is token0", async function () {
      const ctx = await loadFixture(deployFixture);
      const grossToken = ethers.parseEther("1000");
      const grossWeth = ethers.parseEther("10");
      await setUpPosition(ctx, true, grossToken, grossWeth);

      const supplyBefore = await ctx.projectToken.totalSupply();

      await expect(ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID))
        .to.emit(ctx.feeLocker, "FeesDistributed")
        .withArgs(
          POSITION_ID,
          grossToken / 2n,   // tokenBurned (default 50/50)
          grossToken / 2n,   // tokenToStaking
          grossWeth / 2n,    // wethToStaking
          grossWeth / 2n     // wethToPlatform
        );

      expect(await ctx.projectToken.totalSupply()).to.equal(supplyBefore - grossToken / 2n);
      // Nobody is staked in this fixture, so StakingPool.notifyReward reroutes
      // the staking-designated share straight to its own treasury.
      expect(await ctx.projectToken.balanceOf(ctx.stakingTreasury.address)).to.equal(grossToken / 2n);
      expect(await ctx.weth.balanceOf(ctx.stakingTreasury.address)).to.equal(grossWeth / 2n);
      expect(await ctx.weth.balanceOf(ctx.platformRecipient.address)).to.equal(grossWeth / 2n);
    });

    it("splits fees correctly when projectToken is token1 (reversed ordering)", async function () {
      const ctx = await loadFixture(deployFixture);
      const grossToken = ethers.parseEther("400");
      const grossWeth = ethers.parseEther("6");
      await setUpPosition(ctx, false, grossToken, grossWeth);

      await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

      expect(await ctx.projectToken.balanceOf(ctx.stakingTreasury.address)).to.equal(grossToken / 2n);
      expect(await ctx.weth.balanceOf(ctx.stakingTreasury.address)).to.equal(grossWeth / 2n);
      expect(await ctx.weth.balanceOf(ctx.platformRecipient.address)).to.equal(grossWeth / 2n);
    });

    it("is permissionless — any address can trigger collectAndDistribute", async function () {
      const ctx = await loadFixture(deployFixture);
      await setUpPosition(ctx, true, ethers.parseEther("100"), ethers.parseEther("1"));
      await expect(ctx.feeLocker.connect(ctx.alice).collectAndDistribute(POSITION_ID)).to.not.be.revert(ethers);
    });

    it("reverts for an unregistered position id", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.feeLocker.connect(ctx.other).collectAndDistribute(999)
      ).to.be.revertedWithCustomError(ctx.feeLocker, "PositionNotFound");
    });

    it("handles a WETH-only fee event (no token fees) without burning or approving zero", async function () {
      const ctx = await loadFixture(deployFixture);
      const grossWeth = ethers.parseEther("5");
      await setUpPosition(ctx, true, 0n, grossWeth);

      await expect(ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID))
        .to.emit(ctx.feeLocker, "FeesDistributed")
        .withArgs(POSITION_ID, 0, 0, grossWeth / 2n, grossWeth / 2n);

      expect(await ctx.projectToken.balanceOf(await ctx.stakingPool.getAddress())).to.equal(0);
    });

    it("accumulates claimCount and cumulative stats across multiple collects", async function () {
      const ctx = await loadFixture(deployFixture);
      await setUpPosition(ctx, true, ethers.parseEther("100"), ethers.parseEther("2"));
      await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

      // Load a second batch of fees onto the same position.
      const grossToken2 = ethers.parseEther("50");
      const grossWeth2 = ethers.parseEther("1");
      await ctx.positionManager.setCollectable(NFT_TOKEN_ID, grossToken2, grossWeth2);
      await ctx.projectToken.mint(await ctx.positionManager.getAddress(), grossToken2);
      await ctx.weth.mint(await ctx.positionManager.getAddress(), grossWeth2);
      await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

      const stats = await ctx.feeLocker.getPositionStats(POSITION_ID);
      expect(stats.claimCount).to.equal(2);
      expect(stats.burnCount).to.equal(2);
      expect(stats.totalTokenClaimedToStaking).to.equal(
        ethers.parseEther("100") / 2n + grossToken2 / 2n
      );
      expect(stats.totalWethClaimedToPlatform).to.equal(
        ethers.parseEther("2") / 2n + grossWeth2 / 2n
      );
    });
  });

  describe("admin controls and the anti-rug platform-share ceiling", function () {
    it("allows the owner to adjust the weth split within the 50% platform cap", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.feeLocker.connect(ctx.admin).setWethDistribution(3000, 7000)).to.not.be.revert(ethers);
      expect(await ctx.feeLocker.wethPlatformBps()).to.equal(3000);
    });

    it("reverts if platformBps exceeds MAX_PLATFORM_BPS even when bps sum to 10000", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.feeLocker.connect(ctx.admin).setWethDistribution(5001, 4999)
      ).to.be.revertedWithCustomError(ctx.feeLocker, "PlatformShareTooHigh");
    });

    it("allows exactly the 50% ceiling", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.feeLocker.connect(ctx.admin).setWethDistribution(5000, 5000)).to.not.be.revert(ethers);
    });

    it("reverts setWethDistribution if the two values don't sum to 10000", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.feeLocker.connect(ctx.admin).setWethDistribution(4000, 4000)
      ).to.be.revertedWithCustomError(ctx.feeLocker, "InvalidBps");
    });

    it("does not cap the token burn/staking split — burn side is uncapped by design", async function () {
      const ctx = await loadFixture(deployFixture);
      // 100% burn, 0% to staking — allowed, since only the WETH *platform*
      // share is treated as rug-risk; burning benefits all holders, not a
      // party who could extract it.
      await expect(ctx.feeLocker.connect(ctx.admin).setTokenDistribution(10000, 0)).to.not.be.revert(ethers);
    });

    it("reverts setTokenDistribution if the two values don't sum to 10000", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.feeLocker.connect(ctx.admin).setTokenDistribution(3000, 3000)
      ).to.be.revertedWithCustomError(ctx.feeLocker, "InvalidBps");
    });

    it("reverts admin setters when called by a non-owner", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.feeLocker.connect(ctx.alice).setWethDistribution(4000, 6000)).to.be.revert(ethers);
      await expect(ctx.feeLocker.connect(ctx.alice).setTokenDistribution(4000, 6000)).to.be.revert(ethers);
      await expect(ctx.feeLocker.connect(ctx.alice).setPlatformRecipient(ctx.alice.address)).to.be.revert(
        ethers
      );
    });

    it("reverts setPlatformRecipient with the zero address", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.feeLocker.connect(ctx.admin).setPlatformRecipient(ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(ctx.feeLocker, "ZeroAddress");
    });

    it("lets the owner repoint a position at a new staking pool via setStakingPool", async function () {
      const ctx = await loadFixture(deployFixture);
      await setUpPosition(ctx, true, ethers.parseEther("10"), ethers.parseEther("1"));

      await expect(ctx.feeLocker.connect(ctx.admin).setStakingPool(POSITION_ID, ctx.alice.address))
        .to.emit(ctx.feeLocker, "StakingPoolChanged");

      const pos = await ctx.feeLocker.positions(POSITION_ID);
      expect(pos.stakingPool).to.equal(ctx.alice.address);
    });
  });

  describe("collectAndDistribute — behavior under changed splits", function () {
    it("applies a newly-set weth split on the next distribution, not retroactively", async function () {
        const ctx = await loadFixture(deployFixture);
        const grossToken = ethers.parseEther("100");
        const grossWeth = ethers.parseEther("10");
        await setUpPosition(ctx, true, grossToken, grossWeth);

        // First collect under the default 50/50.
        await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);
        const statsAfterFirst = await ctx.feeLocker.getPositionStats(POSITION_ID);
        expect(statsAfterFirst.totalWethClaimedToPlatform).to.equal(grossWeth / 2n);
        expect(statsAfterFirst.totalWethClaimedToStaking).to.equal(grossWeth / 2n);

        // Change the split to 20% platform / 80% staking.
        await ctx.feeLocker.connect(ctx.admin).setWethDistribution(2000, 8000);

        // Load a second batch and collect again.
        const grossWeth2 = ethers.parseEther("10");
        await ctx.positionManager.setCollectable(NFT_TOKEN_ID, 0, grossWeth2);
        await ctx.weth.mint(await ctx.positionManager.getAddress(), grossWeth2);
        await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

        const statsAfterSecond = await ctx.feeLocker.getPositionStats(POSITION_ID);
        // First batch's recorded totals must be untouched by the later split change.
        const platformDelta = statsAfterSecond.totalWethClaimedToPlatform - statsAfterFirst.totalWethClaimedToPlatform;
        const stakingDelta = statsAfterSecond.totalWethClaimedToStaking - statsAfterFirst.totalWethClaimedToStaking;
        expect(platformDelta).to.equal((grossWeth2 * 2000n) / 10000n);
        expect(stakingDelta).to.equal((grossWeth2 * 8000n) / 10000n);
    });

    it("applies a newly-set token split (burn vs staking) on the next distribution", async function () {
        const ctx = await loadFixture(deployFixture);
        await setUpPosition(ctx, true, ethers.parseEther("100"), 0n);
        await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

        // Move to 90% burn / 10% staking.
        await ctx.feeLocker.connect(ctx.admin).setTokenDistribution(9000, 1000);

        const grossToken2 = ethers.parseEther("100");
        await ctx.positionManager.setCollectable(NFT_TOKEN_ID, grossToken2, 0);
        await ctx.projectToken.mint(await ctx.positionManager.getAddress(), grossToken2);

        // Snapshot supply only after the new batch of fee-tokens has landed in
        // the position manager — otherwise the mint itself gets counted against
        // the burn delta we're trying to isolate.
        const supplyBefore = await ctx.projectToken.totalSupply();

        await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

        const expectedBurn = (grossToken2 * 9000n) / 10000n;
        const expectedStaking = grossToken2 - expectedBurn;
        expect(supplyBefore - (await ctx.projectToken.totalSupply())).to.equal(expectedBurn);
        expect(await ctx.projectToken.balanceOf(ctx.stakingTreasury.address)).to.equal(
        ethers.parseEther("50") + expectedStaking // 50 from the first, default-split collect
        );
    });

    it("handles the 0/10000 and 10000/0 extremes on the weth split without reverting", async function () {
        const ctx = await loadFixture(deployFixture);
        await setUpPosition(ctx, true, 0n, ethers.parseEther("5"));

        await ctx.feeLocker.connect(ctx.admin).setWethDistribution(0, 10000);
        await expect(ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID)).to.not.be.revert(ethers);
        expect(await ctx.weth.balanceOf(ctx.platformRecipient.address)).to.equal(0);
        expect(await ctx.weth.balanceOf(ctx.stakingTreasury.address)).to.equal(ethers.parseEther("5"));
    });

    it("rejects 10000/0 on the weth split — platform share would exceed the cap", async function () {
        const ctx = await loadFixture(deployFixture);
        await expect(
        ctx.feeLocker.connect(ctx.admin).setWethDistribution(10000, 0)
        ).to.be.revertedWithCustomError(ctx.feeLocker, "PlatformShareTooHigh");
    });

    it("handles the 0/10000 extreme on the token split (no burn at all)", async function () {
        const ctx = await loadFixture(deployFixture);
        await ctx.feeLocker.connect(ctx.admin).setTokenDistribution(0, 10000);
        await setUpPosition(ctx, true, ethers.parseEther("100"), 0n);

        const supplyBefore = await ctx.projectToken.totalSupply();
        await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

        expect(await ctx.projectToken.totalSupply()).to.equal(supplyBefore); // nothing burned
        expect(await ctx.projectToken.balanceOf(ctx.stakingTreasury.address)).to.equal(ethers.parseEther("100"));
    });
    });
});
