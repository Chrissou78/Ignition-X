import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function emptyInfo(royaltyBps = 0) {
  return {
    deployer: ZERO_ADDRESS,
    baseURI: "ipfs://collection/",
    coverImage: "ipfs://cover.png",
    description: "desc",
    royaltyBps,
  };
}

async function deployFixture() {
  const [admin, platformRecipient, creator, holderA, holderB, holderC, sponsor, other] = await ethers.getSigners();

  const LaunchNFT = await ethers.getContractFactory("LaunchNFT");
  const implementation = await LaunchNFT.deploy();

  const NFTFactory = await ethers.getContractFactory("LaunchNFTFactory");
  const nftFactory = await NFTFactory.deploy(await implementation.getAddress(), admin.address, platformRecipient.address);

  const Distributor = await ethers.getContractFactory("NFTRevenueDistributor");
  const distributor = await Distributor.deploy(admin.address, platformRecipient.address);

  // A 3-token collection: A holds tokenId 0, B holds 1, C holds 2.
  const tx = await nftFactory.connect(creator).createCollection("Reward Test", "RWD", 10, 0, 0, emptyInfo(), 0);
  const receipt = await tx.wait();
  const event = receipt!.logs
    .map((log: any) => {
      try {
        return nftFactory.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((e: any) => e?.name === "CollectionLaunched");
  const collection = await ethers.getContractAt("LaunchNFT", event!.args.collection as string);

  await collection.connect(holderA).mint(1, { value: 0 });
  await collection.connect(holderB).mint(1, { value: 0 });
  await collection.connect(holderC).mint(1, { value: 0 });

  const MockERC20 = await ethers.getContractFactory("MockERC20");
  const rewardToken = await MockERC20.deploy("Reward", "RWD20");
  await rewardToken.mint(sponsor.address, ethers.parseEther("10000"));
  await rewardToken.connect(sponsor).approve(await distributor.getAddress(), ethers.MaxUint256);

  const MockFeeOnTransferERC20 = await ethers.getContractFactory("MockFeeOnTransferERC20");
  const feeToken = await MockFeeOnTransferERC20.deploy("Fee-on-transfer", "FOT", 500); // 5% tax
  await feeToken.mint(sponsor.address, ethers.parseEther("10000"));
  await feeToken.connect(sponsor).approve(await distributor.getAddress(), ethers.MaxUint256);

  return { admin, platformRecipient, creator, holderA, holderB, holderC, sponsor, other, collection, distributor, rewardToken, feeToken };
}

describe("NFTRevenueDistributor", function () {
  describe("native ETH distributions", function () {
    it("splits an ETH distribution equally across every minted tokenId, 1% platform fee", async function () {
      const { platformRecipient, holderA, holderB, holderC, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3"); // 1 ETH per token, minus 1% fee

      await expect(
        distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "Q1 rewards", { value: amount })
      )
        .to.emit(distributor, "DistributionCreated")
        .withArgs(1, await collection.getAddress(), ZERO_ADDRESS, sponsor.address, amount, 3, "Q1 rewards");

      const platformBefore = await ethers.provider.getBalance(platformRecipient.address);
      const aBefore = await ethers.provider.getBalance(holderA.address);

      const tx = await distributor.connect(holderA).claim(1, 0);
      await expect(tx).to.emit(distributor, "RewardClaimed").withArgs(1, 0, holderA.address, ethers.parseEther("0.99"), ethers.parseEther("0.01"));
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;

      expect(await ethers.provider.getBalance(holderA.address)).to.equal(aBefore + ethers.parseEther("0.99") - gasCost);
      expect(await ethers.provider.getBalance(platformRecipient.address)).to.equal(platformBefore + ethers.parseEther("0.01"));

      await distributor.connect(holderB).claim(1, 1);
      await distributor.connect(holderC).claim(1, 2);
    });

    it("reverts a double-claim on the same tokenId", async function () {
      const { holderA, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });
      await distributor.connect(holderA).claim(1, 0);
      await expect(distributor.connect(holderA).claim(1, 0)).to.be.revertedWithCustomError(distributor, "AlreadyClaimed");
    });

    it("reverts a claim by anyone other than the tokenId's current owner", async function () {
      const { holderB, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });
      await expect(distributor.connect(holderB).claim(1, 0)).to.be.revertedWithCustomError(distributor, "NotTokenOwner");
    });

    it("an unclaimed share follows the NFT to its next holder", async function () {
      const { holderA, holderB, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });

      // holderA sells/transfers tokenId 0 to holderB WITHOUT claiming first.
      await collection.connect(holderA).transferFrom(holderA.address, holderB.address, 0);

      await expect(distributor.connect(holderA).claim(1, 0)).to.be.revertedWithCustomError(distributor, "NotTokenOwner");
      await expect(distributor.connect(holderB).claim(1, 0)).to.emit(distributor, "RewardClaimed");
    });

    it("batchClaim lets a holder claim their own tokenIds in one tx, silently skipping ones they don't own or that don't exist", async function () {
      const { holderA, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });

      const before = await ethers.provider.getBalance(holderA.address);
      // tokenId 2 belongs to holderC, not holderA, and 99 doesn't exist —
      // batchClaim should just skip both rather than reverting the whole call.
      const tx = await distributor.connect(holderA).batchClaim(1, [0, 2, 99]);
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;

      expect(await ethers.provider.getBalance(holderA.address)).to.equal(before + ethers.parseEther("0.99") - gasCost);
      expect(await distributor.hasClaimed(1, 0)).to.equal(true);
      expect(await distributor.hasClaimed(1, 2)).to.equal(false);
    });
  });

  describe("ERC-20 distributions", function () {
    it("splits an ERC-20 distribution the same way", async function () {
      const { holderA, collection, distributor, rewardToken, sponsor, platformRecipient } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("300");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), await rewardToken.getAddress(), amount, "");

      await distributor.connect(holderA).claim(1, 0);
      expect(await rewardToken.balanceOf(holderA.address)).to.equal(ethers.parseEther("99"));
      expect(await rewardToken.balanceOf(platformRecipient.address)).to.equal(ethers.parseEther("1"));
    });

    it("records the actual amount received for a fee-on-transfer reward token, not the requested amount", async function () {
      const { holderA, holderB, holderC, collection, distributor, feeToken, sponsor } = await loadFixture(deployFixture);
      const requested = ethers.parseEther("300");
      const expectedReceived = (requested * 9500n) / 10000n; // 5% tax
      await expect(
        distributor.connect(sponsor).createDistribution(await collection.getAddress(), await feeToken.getAddress(), requested, "")
      )
        .to.emit(distributor, "DistributionCreated")
        .withArgs(1, await collection.getAddress(), await feeToken.getAddress(), sponsor.address, expectedReceived, 3, "");

      // All three holders must be able to claim in full — if the contract
      // had recorded the untaxed `requested` amount instead, the last
      // claimant could find the contract short.
      await distributor.connect(holderA).claim(1, 0);
      await distributor.connect(holderB).claim(1, 1);
      await distributor.connect(holderC).claim(1, 2);
      expect(await feeToken.balanceOf(await distributor.getAddress())).to.equal(0);
    });
  });

  describe("reclaim and cancel", function () {
    it("reverts reclaimUnclaimed before expiry, and by anyone other than the original depositor", async function () {
      const { holderA, collection, distributor, sponsor, other } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });
      await distributor.connect(holderA).claim(1, 0);

      await expect(distributor.connect(sponsor).reclaimUnclaimed(1)).to.be.revertedWithCustomError(distributor, "DistributionNotExpired");
      await time.increase(366 * 24 * 3600);
      await expect(distributor.connect(other).reclaimUnclaimed(1)).to.be.revertedWithCustomError(distributor, "NotDepositor");
    });

    it("lets the original depositor reclaim unclaimed shares (+ rounding dust) after expiry", async function () {
      const { holderA, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });
      await distributor.connect(holderA).claim(1, 0); // only 1 of 3 shares claimed

      await time.increase(366 * 24 * 3600);
      const before = await ethers.provider.getBalance(sponsor.address);
      const tx = await distributor.connect(sponsor).reclaimUnclaimed(1);
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;

      // 2 unclaimed shares of 1 ETH each = 2 ETH back.
      expect(await ethers.provider.getBalance(sponsor.address)).to.equal(before + ethers.parseEther("2") - gasCost);
    });

    it("cancelDistribution (admin override) always refunds the ORIGINAL DEPOSITOR, never the admin's own wallet", async function () {
      const { admin, holderA, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });
      await distributor.connect(holderA).claim(1, 0);

      const sponsorBefore = await ethers.provider.getBalance(sponsor.address);
      const adminBefore = await ethers.provider.getBalance(admin.address);
      const tx = await distributor.connect(admin).cancelDistribution(1);
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;

      expect(await ethers.provider.getBalance(sponsor.address)).to.equal(sponsorBefore + ethers.parseEther("2"));
      expect(await ethers.provider.getBalance(admin.address)).to.equal(adminBefore - gasCost);

      // Cancelling marks the whole distribution reclaimed, not just this
      // one tokenId — a further claim attempt (even a fresh, never-claimed
      // tokenId) hits that check first.
      await expect(distributor.connect(holderA).claim(1, 0)).to.be.revertedWithCustomError(distributor, "AlreadyReclaimed");
    });

    it("only the owner can cancel a distribution", async function () {
      const { other, collection, distributor, sponsor } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("3");
      await distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, amount, "", { value: amount });
      await expect(distributor.connect(other).cancelDistribution(1)).to.be.revertedWithCustomError(distributor, "OwnableUnauthorizedAccount");
    });
  });

  describe("admin", function () {
    it("caps platformFeeBps at MAX_PLATFORM_FEE_BPS", async function () {
      const { admin, distributor } = await loadFixture(deployFixture);
      await expect(distributor.connect(admin).setPlatformFeeBps(1001)).to.be.revertedWithCustomError(distributor, "FeeTooHigh");
    });

    it("only the owner can change the platform recipient", async function () {
      const { other, distributor } = await loadFixture(deployFixture);
      await expect(distributor.connect(other).setPlatformRecipient(other.address)).to.be.revertedWithCustomError(
        distributor,
        "OwnableUnauthorizedAccount"
      );
    });
  });
});

// ---------------------------------------------------------------
// Regression: cross-distribution drain via out-of-range tokenIds.
// ---------------------------------------------------------------
describe("NFTRevenueDistributor — tokenId bounds (CRITICAL regression)", function () {
  it("cannot claim a tokenId minted AFTER the distribution was created, draining other distributions", async function () {
    const [admin, platformRecipient, creator, holderA, holderB, holderC, sponsor] = await ethers.getSigners();

    const LaunchNFT = await ethers.getContractFactory("LaunchNFT");
    const implementation = await LaunchNFT.deploy();
    const NFTFactory = await ethers.getContractFactory("LaunchNFTFactory");
    const nftFactory = await NFTFactory.deploy(await implementation.getAddress(), admin.address, platformRecipient.address);
    const Distributor = await ethers.getContractFactory("NFTRevenueDistributor");
    const distributor = await Distributor.deploy(admin.address, platformRecipient.address);

    const tx = await nftFactory.connect(creator).createCollection("Bound", "BND", 100, 0, 0, {
      deployer: "0x0000000000000000000000000000000000000000",
      baseURI: "ipfs://c/", coverImage: "ipfs://x.png", description: "d", royaltyBps: 0,
    }, 0);
    const rc = await tx.wait();
    const ev = rc!.logs.map((l: any) => { try { return nftFactory.interface.parseLog(l); } catch { return null; } })
      .find((e: any) => e?.name === "CollectionLaunched");
    const collection = await ethers.getContractAt("LaunchNFT", ev!.args.collection as string);

    // 3 tokens exist when distribution #1 is funded with 3 ETH -> share = 1 ETH.
    await collection.connect(holderA).mint(1, { value: 0 });
    await collection.connect(holderB).mint(1, { value: 0 });
    await collection.connect(holderC).mint(1, { value: 0 });
    await distributor.connect(sponsor).createDistribution(await collection.getAddress(), "0x0000000000000000000000000000000000000000", ethers.parseEther("3"), "round 1", { value: ethers.parseEther("3") });

    // A SECOND, unrelated distribution parks more funds in the same contract.
    await distributor.connect(sponsor).createDistribution(await collection.getAddress(), "0x0000000000000000000000000000000000000000", ethers.parseEther("30"), "round 2", { value: ethers.parseEther("30") });

    // Collection keeps minting — tokenIds 3..9 did NOT exist for round 1.
    await collection.connect(holderA).mint(7, { value: 0 });

    // Round 1's three legitimate shares.
    await distributor.connect(holderA).claim(1, 0);
    await distributor.connect(holderB).claim(1, 1);
    await distributor.connect(holderC).claim(1, 2);

    // tokenId 3 was never part of round 1's 3-way split. Claiming it would
    // pay a 4th full share out of a 3-share distribution — money that can
    // only come from round 2's escrowed funds.
    await expect(distributor.connect(holderA).claim(1, 3)).to.be.revertedWithCustomError(distributor, "TokenIdOutOfRange");

    // Round 1 paid out exactly its 3 ETH, no more.
    expect(await ethers.provider.getBalance(await distributor.getAddress())).to.equal(ethers.parseEther("30"));
  });
});

describe("NFTRevenueDistributor — dust guard", function () {
  it("rejects a round too small to pay even 1 wei per token", async function () {
    const { collection, distributor, sponsor } = await loadFixture(deployFixture);
    // 3 tokens minted; 2 wei can't split 3 ways.
    await expect(
      distributor.connect(sponsor).createDistribution(await collection.getAddress(), ZERO_ADDRESS, 2n, "dust", { value: 2n })
    ).to.be.revertedWithCustomError(distributor, "AmountTooSmall");
  });
});
