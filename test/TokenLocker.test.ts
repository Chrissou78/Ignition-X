import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

async function deployFixture() {
  const [owner, feeRecipient, feeder, alice, bob] = await ethers.getSigners();

  const MockERC20 = await ethers.getContractFactory("MockERC20");
  const projectToken = await MockERC20.deploy("Project", "PRJ");
  const weth = await MockERC20.deploy("Wrapped Ether", "WETH");

  const MockPool = await ethers.getContractFactory("MockUniswapV3Pool");
  const uniPool = await MockPool.deploy(0); // tick unused by TokenLocker's own tests

  const StakingPool = await ethers.getContractFactory("StakingPool");
  const stakingPool = await StakingPool.deploy(
    await projectToken.getAddress(),
    await weth.getAddress(),
    await uniPool.getAddress(),
    owner.address, // treasury — irrelevant here, no bonus conversions in these tests
    owner.address
  );
  await stakingPool.connect(owner).setFeeder(feeder.address, true);
  await projectToken.mint(feeder.address, ethers.parseEther("1000000"));
  await weth.mint(feeder.address, ethers.parseEther("1000000"));
  await projectToken.connect(feeder).approve(await stakingPool.getAddress(), ethers.MaxUint256);
  await weth.connect(feeder).approve(await stakingPool.getAddress(), ethers.MaxUint256);

  const TokenLocker = await ethers.getContractFactory("TokenLocker");
  const locker = await TokenLocker.deploy(owner.address, feeRecipient.address);
  const LOCK_FEE = await locker.LOCK_FEE();

  await projectToken.mint(alice.address, ethers.parseEther("10000"));
  await projectToken.mint(bob.address, ethers.parseEther("10000"));
  await projectToken.connect(alice).approve(await locker.getAddress(), ethers.MaxUint256);
  await projectToken.connect(bob).approve(await locker.getAddress(), ethers.MaxUint256);

  // A second, unrelated token with no staking pool at all — the plain-hold path.
  const plainToken = await MockERC20.deploy("Plain", "PLN");
  await plainToken.mint(alice.address, ethers.parseEther("10000"));
  await plainToken.connect(alice).approve(await locker.getAddress(), ethers.MaxUint256);

  // A mock LP position NFT (mimics Uniswap V3's NonfungiblePositionManager)
  // for the lockNFT()/unlockNFT()/collectNFTFees() tests.
  const MockPositionManager = await ethers.getContractFactory("MockPositionManager");
  const positionManager = await MockPositionManager.deploy();
  const token0 = await MockERC20.deploy("Token0", "T0");
  const token1 = await MockERC20.deploy("Token1", "T1");
  await token0.mint(await positionManager.getAddress(), ethers.parseEther("1000"));
  await token1.mint(await positionManager.getAddress(), ethers.parseEther("1000"));

  // A deflationary/fee-on-transfer token — every transfer delivers less
  // than requested. Exercises TokenLocker's balance-delta capture in
  // lock() (see the audit note in contracts/TokenLocker.sol).
  const MockFeeOnTransferERC20 = await ethers.getContractFactory("MockFeeOnTransferERC20");
  const feeToken = await MockFeeOnTransferERC20.deploy("Fee-on-transfer", "FOT", 500); // 5% tax
  await feeToken.mint(alice.address, ethers.parseEther("10000"));
  await feeToken.connect(alice).approve(await locker.getAddress(), ethers.MaxUint256);

  return {
    owner,
    feeRecipient,
    feeder,
    alice,
    bob,
    projectToken,
    weth,
    plainToken,
    stakingPool,
    locker,
    LOCK_FEE,
    positionManager,
    token0,
    token1,
    feeToken,
  };
}

/// @dev Mints a fresh position NFT owned by `owner` on `positionManager`,
///      returning its tokenId. Mirrors real-world flow closely enough for
///      TokenLocker's tests (which never care about liquidity/fee math on
///      the position side, only ownership + collect()).
async function mintPosition(positionManager: any, token0: any, token1: any, owner: any) {
  const tx = await positionManager.mint({
    token0: await token0.getAddress(),
    token1: await token1.getAddress(),
    fee: 3000,
    tickLower: 0,
    tickUpper: 0,
    amount0Desired: 0,
    amount1Desired: 0,
    amount0Min: 0,
    amount1Min: 0,
    recipient: owner.address,
    deadline: ethers.MaxUint256,
  });
  await tx.wait();
  return await positionManager.nextTokenId() - 1n;
}

describe("TokenLocker", function () {
  describe("plain hold (no staking pool)", function () {
    it("returns the exact principal at unlock, no fee, no rewards", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;

      const before = await plainToken.balanceOf(alice.address);
      await locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("100"), unlockTime, ethers.ZeroAddress, { value: LOCK_FEE });
      expect(await plainToken.balanceOf(alice.address)).to.equal(before - ethers.parseEther("100"));

      await time.increaseTo(unlockTime + 1);
      await expect(locker.connect(alice).unlock(1))
        .to.emit(locker, "Unlocked")
        .withArgs(1, ethers.parseEther("100"), 0, 0, 0, 0);

      expect(await plainToken.balanceOf(alice.address)).to.equal(before);
    });

    it("reverts unlock before unlockTime", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("100"), unlockTime, ethers.ZeroAddress, { value: LOCK_FEE });
      await expect(locker.connect(alice).unlock(1)).to.be.revertedWithCustomError(locker, "StillLocked");
    });

    it("reverts if a non-owner tries to unlock", async function () {
      const { alice, bob, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("100"), unlockTime, ethers.ZeroAddress, { value: LOCK_FEE });
      await time.increaseTo(unlockTime + 1);
      await expect(locker.connect(bob).unlock(1)).to.be.revertedWithCustomError(locker, "NotLockOwner");
    });

    it("reverts double-unlock", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("100"), unlockTime, ethers.ZeroAddress, { value: LOCK_FEE });
      await time.increaseTo(unlockTime + 1);
      await locker.connect(alice).unlock(1);
      await expect(locker.connect(alice).unlock(1)).to.be.revertedWithCustomError(locker, "AlreadyWithdrawn");
    });

    it("reverts a zero amount or a past unlock time", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      await expect(
        locker.connect(alice).lock(await plainToken.getAddress(), 0, (await time.latest()) + 3600, ethers.ZeroAddress, { value: LOCK_FEE })
      ).to.be.revertedWithCustomError(locker, "ZeroAmount");
      await expect(
        locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("1"), (await time.latest()) - 1, ethers.ZeroAddress, { value: LOCK_FEE })
      ).to.be.revertedWithCustomError(locker, "UnlockInPast");
    });

    it("reverts a lock with the wrong ETH fee attached", async function () {
      const { alice, plainToken, locker } = await loadFixture(deployFixture);
      await expect(
        locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("1"), (await time.latest()) + 3600, ethers.ZeroAddress, {
          value: ethers.parseEther("0.0005"),
        })
      ).to.be.revertedWithCustomError(locker, "IncorrectLockFee");
      await expect(
        locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("1"), (await time.latest()) + 3600, ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(locker, "IncorrectLockFee");
    });

    it("forwards the flat lock fee to feeRecipient", async function () {
      const { alice, plainToken, locker, feeRecipient, LOCK_FEE } = await loadFixture(deployFixture);
      const before = await ethers.provider.getBalance(feeRecipient.address);
      await locker.connect(alice).lock(await plainToken.getAddress(), ethers.parseEther("1"), (await time.latest()) + 3600, ethers.ZeroAddress, {
        value: LOCK_FEE,
      });
      expect(await ethers.provider.getBalance(feeRecipient.address)).to.equal(before + LOCK_FEE);
    });
  });

  describe("staked lock — single locker", function () {
    it("stakes on lock() and pays back principal + 90% of rewards, 10% to feeRecipient", async function () {
      const { alice, feeder, feeRecipient, projectToken, weth, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;

      await locker.connect(alice).lock(
        await projectToken.getAddress(),
        ethers.parseEther("100"),
        unlockTime,
        await stakingPool.getAddress(),
        { value: LOCK_FEE }
      );
      // alice is the locker contract's only staked position for this token —
      // confirm the underlying pool really did receive the stake.
      expect((await stakingPool.userInfo(await locker.getAddress())).staked).to.equal(ethers.parseEther("100"));

      // StakingPool splits an incoming token reward 50/50 between staker
      // rewards and the bonus reserve by default (stakerShareBps=5000) —
      // only the staker-reward half (100 of the 200) is ever claimable as
      // "rewards" here; the other half never reaches this locker at all.
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), ethers.parseEther("200"));

      const [wethNetPreview, tokenNetPreview, wethFeePreview, tokenFeePreview] = await locker.previewUnlock(1);
      expect(wethNetPreview).to.equal(ethers.parseEther("9")); // 90% of 10
      expect(wethFeePreview).to.equal(ethers.parseEther("1")); // 10% of 10
      expect(tokenNetPreview).to.equal(ethers.parseEther("90")); // 90% of the 100 staker-reward half
      expect(tokenFeePreview).to.equal(ethers.parseEther("10")); // 10% of that same 100

      await time.increaseTo(unlockTime + 1);

      const aliceTokenBefore = await projectToken.balanceOf(alice.address);
      const aliceWethBefore = await weth.balanceOf(alice.address);

      await expect(locker.connect(alice).unlock(1))
        .to.emit(locker, "Unlocked")
        .withArgs(1, ethers.parseEther("100"), ethers.parseEther("9"), ethers.parseEther("90"), ethers.parseEther("1"), ethers.parseEther("10"));

      expect(await projectToken.balanceOf(alice.address)).to.equal(aliceTokenBefore + ethers.parseEther("100") + ethers.parseEther("90"));
      expect(await weth.balanceOf(alice.address)).to.equal(aliceWethBefore + ethers.parseEther("9"));

      expect(await weth.balanceOf(feeRecipient.address)).to.equal(ethers.parseEther("1"));
      expect(await projectToken.balanceOf(feeRecipient.address)).to.equal(ethers.parseEther("10"));

      // Nothing left staked on the locker's behalf.
      expect((await stakingPool.userInfo(await locker.getAddress())).staked).to.equal(0);
    });

    it("reverts if the supplied staking pool doesn't actually stake this token", async function () {
      const { alice, plainToken, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      await expect(
        locker
          .connect(alice)
          .lock(await plainToken.getAddress(), ethers.parseEther("1"), (await time.latest()) + 3600, await stakingPool.getAddress(), { value: LOCK_FEE })
      ).to.be.revertedWithCustomError(locker, "StakingPoolTokenMismatch");
    });
  });

  describe("staked lock — two lockers sharing one aggregate position", function () {
    it("splits rewards proportionally by each lock's own amount, not evenly", async function () {
      const { alice, bob, feeder, projectToken, weth, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      const lockerAddr = await locker.getAddress();

      // alice locks 300 (75% of the pool), bob locks 100 (25%) — both before
      // any reward lands, so both start from the same zero checkpoint.
      await locker.connect(alice).lock(await projectToken.getAddress(), ethers.parseEther("300"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });
      await locker.connect(bob).lock(await projectToken.getAddress(), ethers.parseEther("100"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });
      expect((await stakingPool.userInfo(lockerAddr)).staked).to.equal(ethers.parseEther("400"));

      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("8"), ethers.parseEther("400"));

      const [aliceWethNet] = await locker.previewUnlock(1);
      const [bobWethNet] = await locker.previewUnlock(2);
      expect(aliceWethNet).to.equal(ethers.parseEther("5.4")); // 75% of 8, minus 10% fee = 6 * 0.9
      expect(bobWethNet).to.equal(ethers.parseEther("1.8")); // 25% of 8, minus 10% fee = 2 * 0.9

      await time.increaseTo(unlockTime + 1);
      await locker.connect(alice).unlock(1);

      // bob's lock is untouched by alice's unlock — still correctly
      // attributed against the checkpoint from when HE locked, not
      // diluted or double-counted by alice leaving.
      const [bobWethNetAfter] = await locker.previewUnlock(2);
      expect(bobWethNetAfter).to.equal(ethers.parseEther("1.8"));

      await locker.connect(bob).unlock(2);
      expect(await weth.balanceOf(bob.address)).to.equal(ethers.parseEther("1.8"));
      // notifyReward(_, 400) -> only the 200 staker-reward half is
      // claimable; bob's 25% share of that is 50, minus the 10% fee = 45.
      expect(await projectToken.balanceOf(bob.address)).to.equal(
        ethers.parseEther("10000") - ethers.parseEther("100") + ethers.parseEther("100") + ethers.parseEther("45")
      );
    });

    it("a later lock on the same token doesn't retroactively dilute an earlier lock's already-accrued reward", async function () {
      const { alice, bob, feeder, projectToken, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;

      await locker.connect(alice).lock(await projectToken.getAddress(), ethers.parseEther("100"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), 0); // alice alone earns all 10 WETH so far

      // bob joins AFTER that reward already landed — must not retroactively
      // claim a share of the reward that accrued before he ever locked.
      await locker.connect(bob).lock(await projectToken.getAddress(), ethers.parseEther("100"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });

      const [aliceWethNet] = await locker.previewUnlock(1);
      const [bobWethNet] = await locker.previewUnlock(2);
      expect(aliceWethNet).to.equal(ethers.parseEther("9")); // 90% of the full 10 — none of it shared with bob
      expect(bobWethNet).to.equal(0);
    });
  });

  describe("LP position NFT locks (e.g. Uniswap V3)", function () {
    it("pulls the NFT in on lockNFT() and returns it at unlockNFT(), no rewards fee", async function () {
      const { alice, locker, positionManager, token0, token1, LOCK_FEE } = await loadFixture(deployFixture);
      const pmAddr = await positionManager.getAddress();
      const tokenId = await mintPosition(positionManager, token0, token1, alice);
      const unlockTime = (await time.latest()) + 3600;

      await positionManager.connect(alice).approve(await locker.getAddress(), tokenId);
      await locker.connect(alice).lockNFT(pmAddr, tokenId, unlockTime, { value: LOCK_FEE });
      expect(await positionManager.ownerOf(tokenId)).to.equal(await locker.getAddress());

      await time.increaseTo(unlockTime + 1);
      await expect(locker.connect(alice).unlockNFT(1)).to.emit(locker, "NFTUnlocked").withArgs(1);
      expect(await positionManager.ownerOf(tokenId)).to.equal(alice.address);
    });

    it("reverts unlockNFT before unlockTime, by a non-owner, or twice", async function () {
      const { alice, bob, locker, positionManager, token0, token1, LOCK_FEE } = await loadFixture(deployFixture);
      const pmAddr = await positionManager.getAddress();
      const tokenId = await mintPosition(positionManager, token0, token1, alice);
      const unlockTime = (await time.latest()) + 3600;

      await positionManager.connect(alice).approve(await locker.getAddress(), tokenId);
      await locker.connect(alice).lockNFT(pmAddr, tokenId, unlockTime, { value: LOCK_FEE });
      await expect(locker.connect(alice).unlockNFT(1)).to.be.revertedWithCustomError(locker, "StillLocked");
      await expect(locker.connect(bob).unlockNFT(1)).to.be.revertedWithCustomError(locker, "NotLockOwner");

      await time.increaseTo(unlockTime + 1);
      await locker.connect(alice).unlockNFT(1);
      await expect(locker.connect(alice).unlockNFT(1)).to.be.revertedWithCustomError(locker, "AlreadyWithdrawn");
    });

    it("reverts a lockNFT with the wrong ETH fee attached", async function () {
      const { alice, locker, positionManager, token0, token1 } = await loadFixture(deployFixture);
      const pmAddr = await positionManager.getAddress();
      const tokenId = await mintPosition(positionManager, token0, token1, alice);
      await expect(locker.connect(alice).lockNFT(pmAddr, tokenId, (await time.latest()) + 3600)).to.be.revertedWithCustomError(
        locker,
        "IncorrectLockFee"
      );
    });

    it("lets the owner collect the position's own trading fees at any time, without unlocking it", async function () {
      const { alice, locker, positionManager, token0, token1, LOCK_FEE } = await loadFixture(deployFixture);
      const pmAddr = await positionManager.getAddress();
      const tokenId = await mintPosition(positionManager, token0, token1, alice);
      const unlockTime = (await time.latest()) + 3600;

      await positionManager.connect(alice).approve(await locker.getAddress(), tokenId);
      await locker.connect(alice).lockNFT(pmAddr, tokenId, unlockTime, { value: LOCK_FEE });
      await positionManager.setCollectable(tokenId, ethers.parseEther("5"), ethers.parseEther("3"));

      const before0 = await token0.balanceOf(alice.address);
      const before1 = await token1.balanceOf(alice.address);
      // Net of the 10% platform fee — every reward withdrawal pays it,
      // LP trading fees included (this used to send 100% to the recipient).
      await expect(locker.connect(alice).collectNFTFees(1, alice.address))
        .to.emit(locker, "NFTFeesCollected")
        .withArgs(1, alice.address, ethers.parseEther("4.5"), ethers.parseEther("2.7"));
      expect(await token0.balanceOf(alice.address)).to.equal(before0 + ethers.parseEther("4.5"));
      expect(await token1.balanceOf(alice.address)).to.equal(before1 + ethers.parseEther("2.7"));

      // Position is still locked — collecting fees didn't release it early.
      await expect(locker.connect(alice).unlockNFT(1)).to.be.revertedWithCustomError(locker, "StillLocked");
    });

    it("reverts collectNFTFees by a non-owner or on an unknown/withdrawn lock", async function () {
      const { alice, bob, locker, positionManager, token0, token1, LOCK_FEE } = await loadFixture(deployFixture);
      const pmAddr = await positionManager.getAddress();
      const tokenId = await mintPosition(positionManager, token0, token1, alice);
      const unlockTime = (await time.latest()) + 3600;

      await positionManager.connect(alice).approve(await locker.getAddress(), tokenId);
      await locker.connect(alice).lockNFT(pmAddr, tokenId, unlockTime, { value: LOCK_FEE });
      await expect(locker.connect(bob).collectNFTFees(1, bob.address)).to.be.revertedWithCustomError(locker, "NotLockOwner");
      await expect(locker.connect(alice).collectNFTFees(99, alice.address)).to.be.revertedWithCustomError(locker, "LockNotFound");

      await time.increaseTo(unlockTime + 1);
      await locker.connect(alice).unlockNFT(1);
      await expect(locker.connect(alice).collectNFTFees(1, alice.address)).to.be.revertedWithCustomError(locker, "AlreadyWithdrawn");
    });
  });

  describe("fee-on-transfer / deflationary tokens", function () {
    it("records the actual amount received, not the requested amount, so unlock() never overpays", async function () {
      const { alice, feeToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      const requested = ethers.parseEther("100");
      const expectedReceived = (requested * 9500n) / 10000n; // 5% tax

      await expect(locker.connect(alice).lock(await feeToken.getAddress(), requested, unlockTime, ethers.ZeroAddress, { value: LOCK_FEE }))
        .to.emit(locker, "Locked")
        .withArgs(1, await feeToken.getAddress(), alice.address, expectedReceived, unlockTime, ethers.ZeroAddress);

      // The contract's real balance exactly matches what it recorded as
      // this lock's principal — no phantom shortfall waiting to bite a
      // later unlock.
      expect(await feeToken.balanceOf(await locker.getAddress())).to.equal(expectedReceived);

      await time.increaseTo(unlockTime + 1);
      const before = await feeToken.balanceOf(alice.address);
      await locker.connect(alice).unlock(1);
      // alice receives back only what was actually locked (itself taxed
      // again on the way out) — never a promise the contract can't back.
      const afterTaxReturn = (expectedReceived * 9500n) / 10000n;
      expect(await feeToken.balanceOf(alice.address)).to.equal(before + afterTaxReturn);
      expect(await feeToken.balanceOf(await locker.getAddress())).to.equal(0);
    });

    it("two lockers on the same fee-on-transfer token can both fully unlock, in either order", async function () {
      const { alice, bob, feeToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await feeToken.mint(bob.address, ethers.parseEther("10000"));
      await feeToken.connect(bob).approve(await locker.getAddress(), ethers.MaxUint256);

      await locker.connect(alice).lock(await feeToken.getAddress(), ethers.parseEther("100"), unlockTime, ethers.ZeroAddress, { value: LOCK_FEE });
      await locker.connect(bob).lock(await feeToken.getAddress(), ethers.parseEther("50"), unlockTime, ethers.ZeroAddress, { value: LOCK_FEE });

      await time.increaseTo(unlockTime + 1);
      // Both unlocks must succeed — if lock() had recorded the untaxed
      // requested amounts, the contract's real balance would run out
      // before the second unlock could pay in full.
      await locker.connect(bob).unlock(2);
      await locker.connect(alice).unlock(1);
      expect(await feeToken.balanceOf(await locker.getAddress())).to.equal(0);
    });
  });

  describe("vesting schedules (lockVesting)", function () {
    it("splits into equal tranches maturing one interval apart, each unlockable in turn", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const start = (await time.latest()) + 3600;
      const MONTH = 30 * 24 * 3600;

      await expect(
        locker.connect(alice).lockVesting(await plainToken.getAddress(), ethers.parseEther("100"), start, MONTH, 10, ethers.ZeroAddress, { value: LOCK_FEE })
      ).to.emit(locker, "VestingScheduleCreated").withArgs(1, await plainToken.getAddress(), alice.address, ethers.parseEther("100"), 10, start, MONTH);

      const ids = await locker.getScheduleLockIds(1);
      expect(ids.length).to.equal(10);

      await expect(locker.connect(alice).unlock(ids[0])).to.be.revertedWithCustomError(locker, "StillLocked");

      await time.increaseTo(start + 1);
      const before = await plainToken.balanceOf(alice.address);
      await locker.connect(alice).unlock(ids[0]);
      expect(await plainToken.balanceOf(alice.address)).to.equal(before + ethers.parseEther("10"));
      await expect(locker.connect(alice).unlock(ids[1])).to.be.revertedWithCustomError(locker, "StillLocked");

      await time.increaseTo(start + MONTH * 10);
      for (let i = 1; i < 10; i++) await locker.connect(alice).unlock(ids[i]);
      expect(await plainToken.balanceOf(alice.address)).to.equal(before + ethers.parseEther("100"));
      expect(await plainToken.balanceOf(await locker.getAddress())).to.equal(0);
    });

    it("charges the flat lock fee ONCE for the whole schedule, not per tranche", async function () {
      const { alice, plainToken, locker, feeRecipient, LOCK_FEE } = await loadFixture(deployFixture);
      const recipientBefore = await ethers.provider.getBalance(feeRecipient.address);
      await locker.connect(alice).lockVesting(await plainToken.getAddress(), ethers.parseEther("100"), (await time.latest()) + 3600, 86400, 10, ethers.ZeroAddress, { value: LOCK_FEE });
      expect(await ethers.provider.getBalance(feeRecipient.address)).to.equal(recipientBefore + LOCK_FEE);
    });

    it("puts the integer-division remainder in the LAST tranche so nothing is stranded", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const start = (await time.latest()) + 100;
      await locker.connect(alice).lockVesting(await plainToken.getAddress(), 100n, start, 60, 3, ethers.ZeroAddress, { value: LOCK_FEE });
      const ids = await locker.getScheduleLockIds(1);

      expect((await locker.locks(ids[0])).amount).to.equal(33n);
      expect((await locker.locks(ids[1])).amount).to.equal(33n);
      expect((await locker.locks(ids[2])).amount).to.equal(34n);

      await time.increaseTo(start + 300);
      const before = await plainToken.balanceOf(alice.address);
      for (const id of ids) await locker.connect(alice).unlock(id);
      expect(await plainToken.balanceOf(alice.address)).to.equal(before + 100n);
      expect(await plainToken.balanceOf(await locker.getAddress())).to.equal(0);
    });

    it("reports rolled-up schedule progress", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const start = (await time.latest()) + 100;
      await locker.connect(alice).lockVesting(await plainToken.getAddress(), ethers.parseEther("90"), start, 60, 3, ethers.ZeroAddress, { value: LOCK_FEE });
      const ids = await locker.getScheduleLockIds(1);

      let s = await locker.getScheduleSummary(1);
      expect(s.totalAmount).to.equal(ethers.parseEther("90"));
      expect(s.withdrawnAmount).to.equal(0);
      expect(s.tranches).to.equal(3);
      expect(s.nextUnlockTime).to.equal(start);

      await time.increaseTo(start + 1);
      await locker.connect(alice).unlock(ids[0]);
      s = await locker.getScheduleSummary(1);
      expect(s.withdrawnAmount).to.equal(ethers.parseEther("30"));
      expect(s.nextUnlockTime).to.equal(start + 60);
    });

    it("a later tranche earns MORE staking yield than an earlier one, since it stays staked longer", async function () {
      const { alice, feeder, projectToken, weth, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const start = (await time.latest()) + 100;
      await locker.connect(alice).lockVesting(await projectToken.getAddress(), ethers.parseEther("200"), start, 1000, 2, await stakingPool.getAddress(), { value: LOCK_FEE });
      const ids = await locker.getScheduleLockIds(1);

      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), 0);
      await time.increaseTo(start + 1);
      await locker.connect(alice).unlock(ids[0]);
      expect(await weth.balanceOf(alice.address)).to.equal(ethers.parseEther("4.5"));

      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), 0);
      await time.increaseTo(start + 1000 + 1);
      await locker.connect(alice).unlock(ids[1]);
      expect(await weth.balanceOf(alice.address)).to.equal(ethers.parseEther("4.5") + ethers.parseEther("13.5"));
    });

    it("rejects a bad tranche count, zero interval on a multi-tranche schedule, or an amount too small to split", async function () {
      const { alice, plainToken, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const t = await plainToken.getAddress();
      const start = (await time.latest()) + 100;

      await expect(locker.connect(alice).lockVesting(t, 100n, start, 60, 0, ethers.ZeroAddress, { value: LOCK_FEE }))
        .to.be.revertedWithCustomError(locker, "InvalidTrancheCount");
      await expect(locker.connect(alice).lockVesting(t, 100n, start, 60, 61, ethers.ZeroAddress, { value: LOCK_FEE }))
        .to.be.revertedWithCustomError(locker, "InvalidTrancheCount");
      await expect(locker.connect(alice).lockVesting(t, 100n, start, 0, 5, ethers.ZeroAddress, { value: LOCK_FEE }))
        .to.be.revertedWithCustomError(locker, "ZeroInterval");
      await expect(locker.connect(alice).lockVesting(t, 5n, start, 60, 10, ethers.ZeroAddress, { value: LOCK_FEE }))
        .to.be.revertedWithCustomError(locker, "AmountTooSmall");
      await locker.connect(alice).lockVesting(t, 100n, start, 0, 1, ethers.ZeroAddress, { value: LOCK_FEE });
    });

    it("reverts schedule views for an unknown scheduleId", async function () {
      const { locker } = await loadFixture(deployFixture);
      await expect(locker.getScheduleLockIds(1)).to.be.revertedWithCustomError(locker, "ScheduleNotFound");
      await expect(locker.getScheduleSummary(99)).to.be.revertedWithCustomError(locker, "ScheduleNotFound");
    });
  });

  describe("mid-lock reward claims (claimRewards)", function () {
    it("pays accrued rewards without unlocking, minus the 10% fee, principal untouched", async function () {
      const { alice, feeder, feeRecipient, projectToken, weth, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await locker.connect(alice).lock(await projectToken.getAddress(), ethers.parseEther("100"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });

      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), 0);

      const wethBefore = await weth.balanceOf(alice.address);
      const tokenBefore = await projectToken.balanceOf(alice.address);

      await expect(locker.connect(alice).claimRewards(1))
        .to.emit(locker, "RewardsClaimed")
        .withArgs(1, ethers.parseEther("9"), 0, ethers.parseEther("1"), 0);

      expect(await weth.balanceOf(alice.address)).to.equal(wethBefore + ethers.parseEther("9"));
      expect(await weth.balanceOf(feeRecipient.address)).to.equal(ethers.parseEther("1"));
      // Principal is still locked and staked — no token moved back to alice.
      expect(await projectToken.balanceOf(alice.address)).to.equal(tokenBefore);
      expect((await stakingPool.userInfo(await locker.getAddress())).staked).to.equal(ethers.parseEther("100"));
    });

    it("cannot claim the same rewards twice, nor again at unlock", async function () {
      const { alice, feeder, projectToken, weth, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await locker.connect(alice).lock(await projectToken.getAddress(), ethers.parseEther("100"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), 0);

      await locker.connect(alice).claimRewards(1);
      // Nothing left to take.
      await expect(locker.connect(alice).claimRewards(1)).to.be.revertedWithCustomError(locker, "NothingToClaim");

      // And unlock must pay principal only — the reward was already taken.
      await time.increaseTo(unlockTime + 1);
      const wethBefore = await weth.balanceOf(alice.address);
      const tokenBefore = await projectToken.balanceOf(alice.address);
      await locker.connect(alice).unlock(1);
      expect(await weth.balanceOf(alice.address)).to.equal(wethBefore); // no double-pay
      expect(await projectToken.balanceOf(alice.address)).to.equal(tokenBefore + ethers.parseEther("100"));
    });

    it("a claim then a later reward pays only the newly accrued part", async function () {
      const { alice, feeder, weth, projectToken, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await locker.connect(alice).lock(await projectToken.getAddress(), ethers.parseEther("100"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });

      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), 0);
      await locker.connect(alice).claimRewards(1);
      const afterFirst = await weth.balanceOf(alice.address);

      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("4"), 0);
      await locker.connect(alice).claimRewards(1);
      expect(await weth.balanceOf(alice.address)).to.equal(afterFirst + ethers.parseEther("3.6")); // 4 - 10%
    });

    it("only the lock owner can claim, and not on a withdrawn lock", async function () {
      const { alice, bob, feeder, projectToken, stakingPool, locker, LOCK_FEE } = await loadFixture(deployFixture);
      const unlockTime = (await time.latest()) + 3600;
      await locker.connect(alice).lock(await projectToken.getAddress(), ethers.parseEther("100"), unlockTime, await stakingPool.getAddress(), { value: LOCK_FEE });
      await stakingPool.connect(feeder).notifyReward(ethers.parseEther("10"), 0);

      await expect(locker.connect(bob).claimRewards(1)).to.be.revertedWithCustomError(locker, "NotLockOwner");
      await expect(locker.connect(alice).claimRewards(99)).to.be.revertedWithCustomError(locker, "LockNotFound");

      await time.increaseTo(unlockTime + 1);
      await locker.connect(alice).unlock(1);
      await expect(locker.connect(alice).claimRewards(1)).to.be.revertedWithCustomError(locker, "AlreadyWithdrawn");
    });
  });

  describe("LP fee collection now pays the platform fee too", function () {
    it("splits collected LP fees 90/10 instead of sending 100% to the recipient", async function () {
      const { alice, feeRecipient, locker, positionManager, token0, token1, LOCK_FEE } = await loadFixture(deployFixture);
      const pmAddr = await positionManager.getAddress();
      const tokenId = await mintPosition(positionManager, token0, token1, alice);
      await positionManager.setPosition(tokenId, await token0.getAddress(), await token1.getAddress());
      await positionManager.connect(alice).approve(await locker.getAddress(), tokenId);
      await locker.connect(alice).lockNFT(pmAddr, tokenId, (await time.latest()) + 3600, { value: LOCK_FEE });

      await positionManager.setCollectable(tokenId, ethers.parseEther("10"), ethers.parseEther("20"));

      const a0 = await token0.balanceOf(alice.address);
      const a1 = await token1.balanceOf(alice.address);
      await expect(locker.connect(alice).collectNFTFees(1, alice.address))
        .to.emit(locker, "NFTFeesCollected")
        .withArgs(1, alice.address, ethers.parseEther("9"), ethers.parseEther("18"));

      expect(await token0.balanceOf(alice.address)).to.equal(a0 + ethers.parseEther("9"));
      expect(await token1.balanceOf(alice.address)).to.equal(a1 + ethers.parseEther("18"));
      expect(await token0.balanceOf(feeRecipient.address)).to.equal(ethers.parseEther("1"));
      expect(await token1.balanceOf(feeRecipient.address)).to.equal(ethers.parseEther("2"));
      // Nothing stranded in the locker.
      expect(await token0.balanceOf(await locker.getAddress())).to.equal(0);
      expect(await token1.balanceOf(await locker.getAddress())).to.equal(0);
    });
  });
});
