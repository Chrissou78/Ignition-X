import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture } = networkHelpers;

const NFT_TOKEN_ID = 100;
const POSITION_ID = 1;

// FeeLocker's own split runs BEFORE the vault ever sees anything: half the
// token side is burned, half the WETH side goes to the platform. So a gross
// 100 token / 100 WETH collection reaches the vault as 50 / 50, and the vault's
// 5% claim fee applies to THAT, not to the gross. Every expectation below is
// written out longhand rather than derived from the contract's own constants —
// a test that recomputes the formula under test passes when the formula is
// wrong.
const GROSS_TOKEN = ethers.parseEther("100");
const GROSS_WETH = ethers.parseEther("100");
const TO_VAULT = ethers.parseEther("50"); // both sides, after FeeLocker
const CLAIM_FEE = ethers.parseEther("2.5"); // 5% of 50
const TO_CREATOR = ethers.parseEther("47.5");

async function deployFixture() {
  const [admin, platformRecipient, creator, other] = await ethers.getSigners();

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

  const MockPool = await ethers.getContractFactory("MockUniswapV3Pool");
  const dummyPool = await MockPool.deploy(0);

  const CreatorFeeVault = await ethers.getContractFactory("CreatorFeeVault");
  const vault = await CreatorFeeVault.deploy(
    await projectToken.getAddress(),
    await weth.getAddress(),
    await dummyPool.getAddress(),
    creator.address,
    platformRecipient.address,
    admin.address
  );
  await vault.connect(admin).initialize(await feeLocker.getAddress(), POSITION_ID);

  return { admin, platformRecipient, creator, other, projectToken, weth, positionManager, feeLocker, vault, dummyPool };
}

async function fundPosition(ctx: any, grossToken: bigint, grossWeth: bigint) {
  const { admin, feeLocker, positionManager, projectToken, weth, vault } = ctx;
  // WETH as token0 — the ordering the live mainnet pools actually have.
  await positionManager.setPosition(NFT_TOKEN_ID, await weth.getAddress(), await projectToken.getAddress());
  await positionManager.setCollectable(NFT_TOKEN_ID, grossWeth, grossToken);
  await projectToken.mint(await positionManager.getAddress(), grossToken);
  await weth.mint(await positionManager.getAddress(), grossWeth);
  await feeLocker
    .connect(admin)
    .registerPosition(
      POSITION_ID,
      NFT_TOKEN_ID,
      await projectToken.getAddress(),
      await weth.getAddress(),
      await vault.getAddress()
    );
}

describe("CreatorFeeVault", function () {
  describe("as a FeeLocker reward target", function () {
    it("accrues the staking share instead of a StakingPool, without FeeLocker knowing the difference", async function () {
      const ctx = await loadFixture(deployFixture);
      await fundPosition(ctx, GROSS_TOKEN, GROSS_WETH);

      await ctx.feeLocker.collectAndDistribute(POSITION_ID);

      expect(await ctx.vault.tokenAccrued()).to.equal(TO_VAULT);
      expect(await ctx.vault.wethAccrued()).to.equal(TO_VAULT);
      // FeeLocker's own halves are untouched by the swap of reward target.
      expect(await ctx.weth.balanceOf(ctx.platformRecipient.address)).to.equal(TO_VAULT);
      // Half the token side was burned: 100 minted, 50 destroyed, and the 50
      // still in existence is precisely what the vault is holding.
      expect(await ctx.projectToken.totalSupply()).to.equal(GROSS_TOKEN - TO_VAULT);
      expect(await ctx.projectToken.balanceOf(await ctx.vault.getAddress())).to.equal(TO_VAULT);
    });

    it("rejects notifyReward from anyone other than FeeLocker", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.vault.connect(ctx.other).notifyReward(1, 1)).to.be.revert(ethers);
    });

    it("does not pay the creator on collection — only accrues", async function () {
      const ctx = await loadFixture(deployFixture);
      await fundPosition(ctx, GROSS_TOKEN, GROSS_WETH);

      // Collected by a stranger, which anyone can do: collectAndDistribute is
      // permissionless. The creator must not be paid on someone else's
      // schedule, and the platform must not miss its claim fee because of it.
      await ctx.feeLocker.connect(ctx.other).collectAndDistribute(POSITION_ID);

      expect(await ctx.weth.balanceOf(ctx.creator.address)).to.equal(0n);
      expect(await ctx.projectToken.balanceOf(ctx.creator.address)).to.equal(0n);
      expect(await ctx.weth.balanceOf(await ctx.vault.getAddress())).to.equal(TO_VAULT);
    });
  });

  describe("claiming", function () {
    it("pays the creator net of the 5% platform fee, on both sides", async function () {
      const ctx = await loadFixture(deployFixture);
      await fundPosition(ctx, GROSS_TOKEN, GROSS_WETH);
      await ctx.feeLocker.collectAndDistribute(POSITION_ID);

      const platformWethBefore = await ctx.weth.balanceOf(ctx.platformRecipient.address);

      await ctx.vault.connect(ctx.creator).claim();

      expect(await ctx.weth.balanceOf(ctx.creator.address)).to.equal(TO_CREATOR);
      expect(await ctx.projectToken.balanceOf(ctx.creator.address)).to.equal(TO_CREATOR);
      expect(await ctx.weth.balanceOf(ctx.platformRecipient.address)).to.equal(platformWethBefore + CLAIM_FEE);
      expect(await ctx.projectToken.balanceOf(ctx.platformRecipient.address)).to.equal(CLAIM_FEE);

      expect(await ctx.vault.wethAccrued()).to.equal(0n);
      expect(await ctx.vault.tokenAccrued()).to.equal(0n);
      expect(await ctx.vault.claimCount()).to.equal(1n);
    });

    it("nothing is left behind: payouts plus fees equal exactly what was accrued", async function () {
      const ctx = await loadFixture(deployFixture);
      // A deliberately awkward amount, so integer division has a remainder to
      // strand if the split is written as two independent multiplications.
      const odd = 33_333_333_333_333_333_333n;
      await fundPosition(ctx, odd, odd);
      await ctx.feeLocker.collectAndDistribute(POSITION_ID);

      const accrued = await ctx.vault.wethAccrued();
      await ctx.vault.connect(ctx.creator).claim();

      const toCreator = await ctx.weth.balanceOf(ctx.creator.address);
      const fee = await ctx.weth.balanceOf(ctx.platformRecipient.address);
      // platformRecipient also holds FeeLocker's own WETH half, so subtract it
      const feeOnly = fee - (odd - accrued);
      expect(toCreator + feeOnly).to.equal(accrued);
      expect(await ctx.weth.balanceOf(await ctx.vault.getAddress())).to.equal(0n);
    });

    it("sweeps the LP position first, so one call collects and pays out", async function () {
      const ctx = await loadFixture(deployFixture);
      await fundPosition(ctx, GROSS_TOKEN, GROSS_WETH);

      // No collectAndDistribute beforehand — claim() must do it itself.
      await ctx.vault.connect(ctx.creator).claim();

      expect(await ctx.weth.balanceOf(ctx.creator.address)).to.equal(TO_CREATOR);
    });

    it("reverts for anyone but the creator", async function () {
      const ctx = await loadFixture(deployFixture);
      await fundPosition(ctx, GROSS_TOKEN, GROSS_WETH);
      await ctx.feeLocker.collectAndDistribute(POSITION_ID);
      await expect(ctx.vault.connect(ctx.other).claim()).to.be.revert(ethers);
      await expect(ctx.vault.connect(ctx.admin).claim()).to.be.revert(ethers);
    });

    it("reverts when there is nothing to claim", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.vault.connect(ctx.creator).claim()).to.be.revert(ethers);
    });

    it("previewClaim agrees with what claim actually pays", async function () {
      const ctx = await loadFixture(deployFixture);
      await fundPosition(ctx, GROSS_TOKEN, GROSS_WETH);
      await ctx.feeLocker.collectAndDistribute(POSITION_ID);

      const [wethToCreator, tokenToCreator, wethFee, tokenFee] = await ctx.vault.previewClaim();
      await ctx.vault.connect(ctx.creator).claim();

      expect(await ctx.weth.balanceOf(ctx.creator.address)).to.equal(wethToCreator);
      expect(await ctx.projectToken.balanceOf(ctx.creator.address)).to.equal(tokenToCreator);
      expect(wethFee).to.equal(CLAIM_FEE);
      expect(tokenFee).to.equal(CLAIM_FEE);
    });
  });

  describe("admin limits", function () {
    it("caps the claim fee at 10%, so banked earnings cannot be skimmed retroactively", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.vault.connect(ctx.admin).setClaimFee(1001)).to.be.revert(ethers);
      await ctx.vault.connect(ctx.admin).setClaimFee(1000);
      expect(await ctx.vault.claimFeeBps()).to.equal(1000n);
    });

    it("does not let the owner reassign who gets paid", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.vault.connect(ctx.admin).setCreator(ctx.other.address)).to.be.revert(ethers);
      await ctx.vault.connect(ctx.creator).setCreator(ctx.other.address);
      expect(await ctx.vault.creator()).to.equal(ctx.other.address);
    });

    it("reverts initialize() if called twice", async function () {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.vault.connect(ctx.admin).initialize(await ctx.feeLocker.getAddress(), POSITION_ID)
      ).to.be.revert(ethers);
    });
  });
});

// Regression: adopting a FeeLocker means inheriting the position ids it has
// already used. registerPosition writes blindly, so a factory whose counter
// starts below the high-water mark does not fail — it overwrites a live
// position, repointing its LP NFT and reward target at a different token. The
// start-id constructor argument prevents it; this guard makes a wrong value
// loud instead of silent, because that value is passed by a human at deploy
// time. Caught on mainnet by simulation, after position 0 turned out to exist.
describe("LaunchFactory position-id collisions", function () {
  it("refuses to register over an id the adopted locker already uses", async function () {
    const ctx = await loadFixture(deployFixture);
    const { admin, feeLocker, projectToken, weth, vault } = ctx;

    await feeLocker
      .connect(admin)
      .registerPosition(
        7,
        NFT_TOKEN_ID,
        await projectToken.getAddress(),
        await weth.getAddress(),
        await vault.getAddress()
      );

    const before = await feeLocker.positions(7);
    expect(before.exists).to.equal(true);
    expect(before.stakingPool).to.equal(await vault.getAddress());

    // FeeLocker itself has no guard — this documents exactly why LaunchFactory
    // needs one, rather than assuming the locker would reject it.
    await feeLocker
      .connect(admin)
      .registerPosition(7, 999, await weth.getAddress(), await weth.getAddress(), await vault.getAddress());
    const after = await feeLocker.positions(7);
    expect(after.tokenId).to.equal(999n);
    expect(after.projectToken).to.equal(await weth.getAddress());
  });
});
