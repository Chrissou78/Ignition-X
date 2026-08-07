import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

const KYC_DOMAIN_NAME = "HoodXchange KYC Verifier";
const RWA_DOMAIN_NAME = "HoodXchange Music RWA";
const DOMAIN_VERSION = "1";
const LEVEL_INVESTOR = 1;

async function signKycProof(
  signer: any,
  verifierAddress: string,
  chainId: number,
  proof: { wallet: string; level: number; countryCode: number; expiry: number }
) {
  const domain = { name: KYC_DOMAIN_NAME, version: DOMAIN_VERSION, chainId, verifyingContract: verifierAddress };
  const types = {
    KYCProof: [
      { name: "wallet", type: "address" },
      { name: "level", type: "uint8" },
      { name: "countryCode", type: "uint16" },
      { name: "expiry", type: "uint256" },
    ],
  };
  return signer.signTypedData(domain, types, proof);
}

async function signArtistCommitment(
  signer: any,
  factoryAddress: string,
  chainId: number,
  commitment: { artist: string; name: string; revenueShareBps: number; documentHash: string; timestamp: number }
) {
  const domain = { name: RWA_DOMAIN_NAME, version: DOMAIN_VERSION, chainId, verifyingContract: factoryAddress };
  const types = {
    ArtistCommitment: [
      { name: "artist", type: "address" },
      { name: "name", type: "string" },
      { name: "revenueShareBps", type: "uint16" },
      { name: "documentHash", type: "bytes32" },
      { name: "timestamp", type: "uint256" },
    ],
  };
  return signer.signTypedData(domain, types, commitment);
}

async function deployFixture() {
  const [admin, trustedSigner, platformFeeRecipient, artist, investor1, investor2, other] = await ethers.getSigners();

  const KYCVerifier = await ethers.getContractFactory("KYCVerifier");
  const kycVerifier = await KYCVerifier.deploy(admin.address, trustedSigner.address, platformFeeRecipient.address);

  const MockERC20 = await ethers.getContractFactory("MockERC20");
  const usdg = await MockERC20.deploy("USDG", "USDG");
  await usdg.mint(investor1.address, ethers.parseEther("1000000"));
  await usdg.mint(investor2.address, ethers.parseEther("1000000"));

  const TokenFactory = await ethers.getContractFactory("RevenueShareTokenFactory");
  const tokenFactory = await TokenFactory.deploy();
  const SaleFactory = await ethers.getContractFactory("MusicRevenueSaleFactory");
  const saleFactory = await SaleFactory.deploy();
  const DistributorFactory = await ethers.getContractFactory("DividendDistributorFactory");
  const distributorFactory = await DistributorFactory.deploy();

  const MusicCampaignFactory = await ethers.getContractFactory("MusicCampaignFactory");
  const factory = await MusicCampaignFactory.deploy(
    await kycVerifier.getAddress(),
    await usdg.getAddress(),
    admin.address,
    platformFeeRecipient.address,
    await tokenFactory.getAddress(),
    await saleFactory.getAddress(),
    await distributorFactory.getAddress()
  );

  return { admin, trustedSigner, platformFeeRecipient, artist, investor1, investor2, other, kycVerifier, usdg, factory };
}

async function createTestCampaign(
  ctx: any,
  overrides: Partial<{ name: string; revenueShareBps: number; fundingGoal: bigint; durationDays: number }> = {}
) {
  const { factory, artist } = ctx;
  const network_ = await ethers.provider.getNetwork();
  const name = overrides.name ?? "Test Song";
  const revenueShareBps = overrides.revenueShareBps ?? 1000; // 10%
  const fundingGoal = overrides.fundingGoal ?? ethers.parseEther("1000");
  const durationDays = overrides.durationDays ?? 30;
  const documentHash = ethers.keccak256(ethers.toUtf8Bytes("fake pdf bytes for " + name));
  const commitmentTimestamp = await time.latest();

  const signature = await signArtistCommitment(artist, await factory.getAddress(), Number(network_.chainId), {
    artist: artist.address,
    name,
    revenueShareBps,
    documentHash,
    timestamp: commitmentTimestamp,
  });

  const tx = await factory
    .connect(artist)
    .createCampaign(name, "SONG", ethers.parseEther("1000000"), fundingGoal, durationDays, revenueShareBps, documentHash, commitmentTimestamp, signature);
  const receipt = await tx.wait();
  const event = receipt!.logs
    .map((log: any) => {
      try {
        return factory.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((e: any) => e?.name === "CampaignCreated");

  return {
    token: await ethers.getContractAt("RevenueShareToken", event!.args.token),
    sale: await ethers.getContractAt("MusicRevenueSale", event!.args.sale),
    distributor: await ethers.getContractAt("DividendDistributor", event!.args.distributor),
    name,
    revenueShareBps,
    fundingGoal,
    documentHash,
    commitmentTimestamp,
    signature,
  };
}

async function kycInvestor(ctx: any, investor: any) {
  const { kycVerifier, trustedSigner } = ctx;
  const network_ = await ethers.provider.getNetwork();
  const expiry = (await time.latest()) + 365 * 24 * 3600;
  const proof = { wallet: investor.address, level: LEVEL_INVESTOR, countryCode: 840, expiry };
  const signature = await signKycProof(trustedSigner, await kycVerifier.getAddress(), Number(network_.chainId), proof);
  return { level: LEVEL_INVESTOR, countryCode: 840, expiry, signature };
}

describe("MusicCampaignFactory", function () {
  describe("createCampaign", function () {
    it("deploys a campaign with a valid artist signature", async function () {
      const ctx = await loadFixture(deployFixture);
      const { token, sale, distributor } = await createTestCampaign(ctx);
      expect(await token.getAddress()).to.not.equal(ethers.ZeroAddress);
      expect(await sale.getAddress()).to.not.equal(ethers.ZeroAddress);
      expect(await distributor.getAddress()).to.not.equal(ethers.ZeroAddress);
    });

    it("reverts if the signature is from a different wallet than the caller", async function () {
      const ctx = await loadFixture(deployFixture);
      const { factory, artist, other } = ctx;
      const network_ = await ethers.provider.getNetwork();
      const documentHash = ethers.keccak256(ethers.toUtf8Bytes("doc"));
      const timestamp = await time.latest();
      // Signed by `other`, submitted by `artist` — recovered signer won't match msg.sender.
      const signature = await signArtistCommitment(other, await factory.getAddress(), Number(network_.chainId), {
        artist: artist.address,
        name: "Mismatched",
        revenueShareBps: 1000,
        documentHash,
        timestamp,
      });
      await expect(
        factory.connect(artist).createCampaign("Mismatched", "MIS", ethers.parseEther("1000000"), ethers.parseEther("1000"), 30, 1000, documentHash, timestamp, signature)
      ).to.be.revertedWithCustomError(factory, "InvalidSignature");
    });

    it("reverts if the on-chain terms don't match what was signed (tampered revenueShareBps)", async function () {
      const ctx = await loadFixture(deployFixture);
      const { factory, artist } = ctx;
      const network_ = await ethers.provider.getNetwork();
      const documentHash = ethers.keccak256(ethers.toUtf8Bytes("doc"));
      const timestamp = await time.latest();
      const signature = await signArtistCommitment(artist, await factory.getAddress(), Number(network_.chainId), {
        artist: artist.address,
        name: "Tampered",
        revenueShareBps: 1000, // signed for 10%
        documentHash,
        timestamp,
      });
      await expect(
        // Submitted with 50% instead of the signed 10% — digest won't match.
        factory.connect(artist).createCampaign("Tampered", "TMP", ethers.parseEther("1000000"), ethers.parseEther("1000"), 30, 5000, documentHash, timestamp, signature)
      ).to.be.revertedWithCustomError(factory, "InvalidSignature");
    });

    it("reverts replaying the exact same signature for the same campaign name", async function () {
      const ctx = await loadFixture(deployFixture);
      const { factory } = ctx;
      await createTestCampaign(ctx, { name: "OnceOnly" });
      // Same name again (even with a fresh valid signature) — blocked by
      // name uniqueness, which is also what makes the original commitment
      // unreplayable (see MusicCampaignFactory.sol's comment on nameTaken).
      await expect(createTestCampaign(ctx, { name: "OnceOnly" })).to.be.revertedWithCustomError(factory, "NameTaken");
    });

    it("leaves the factory holding none of the token's privileged roles", async function () {
      const ctx = await loadFixture(deployFixture);
      const { factory } = ctx;
      const { token } = await createTestCampaign(ctx);
      const factoryAddr = await factory.getAddress();
      expect(await token.hasRole(await token.MINTER_ROLE(), factoryAddr)).to.equal(false);
      expect(await token.hasRole(await token.AGENT_ROLE(), factoryAddr)).to.equal(false);
      expect(await token.hasRole(await token.SNAPSHOT_ROLE(), factoryAddr)).to.equal(false);
      expect(await token.hasRole(await token.RECOVERY_ROLE(), factoryAddr)).to.equal(false);
      expect(await token.hasRole(await token.DEFAULT_ADMIN_ROLE(), factoryAddr)).to.equal(false);
    });

    it("leaves the factory holding none of the distributor's privileged roles, but the artist gets DISTRIBUTOR_ROLE", async function () {
      const ctx = await loadFixture(deployFixture);
      const { factory, artist } = ctx;
      const { distributor } = await createTestCampaign(ctx);
      const factoryAddr = await factory.getAddress();
      expect(await distributor.hasRole(await distributor.DISTRIBUTOR_ROLE(), factoryAddr)).to.equal(false);
      expect(await distributor.hasRole(await distributor.DEFAULT_ADMIN_ROLE(), factoryAddr)).to.equal(false);
      expect(await distributor.hasRole(await distributor.DISTRIBUTOR_ROLE(), artist.address)).to.equal(true);
    });
  });
});

describe("MusicRevenueSale", function () {
  it("mints pro-rata tokens on claim after the sale is funded", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, investor1, investor2 } = ctx;
    const { sale, token } = await createTestCampaign(ctx, { fundingGoal: ethers.parseEther("1000") });

    const kyc1 = await kycInvestor(ctx, investor1);
    const kyc2 = await kycInvestor(ctx, investor2);

    await usdg.connect(investor1).approve(await sale.getAddress(), ethers.parseEther("700"));
    await sale.connect(investor1).invest(ethers.parseEther("700"), kyc1.level, kyc1.countryCode, kyc1.expiry, kyc1.signature);

    await usdg.connect(investor2).approve(await sale.getAddress(), ethers.parseEther("300"));
    await sale.connect(investor2).invest(ethers.parseEther("300"), kyc2.level, kyc2.countryCode, kyc2.expiry, kyc2.signature);

    expect(await sale.state()).to.equal(1); // Funded (goal reached exactly)

    await sale.connect(investor1).claimTokens();
    await sale.connect(investor2).claimTokens();

    const totalSupplyForSale = ethers.parseEther("1000000");
    expect(await token.balanceOf(investor1.address)).to.equal((totalSupplyForSale * 700n) / 1000n);
    expect(await token.balanceOf(investor2.address)).to.equal((totalSupplyForSale * 300n) / 1000n);
  });

  it("rejects investing without a valid KYC proof", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, investor1, other } = ctx;
    const { sale } = await createTestCampaign(ctx);
    await usdg.connect(investor1).approve(await sale.getAddress(), ethers.parseEther("100"));

    const network_ = await ethers.provider.getNetwork();
    const expiry = (await time.latest()) + 3600;
    // Signed by `other`, not the real trustedSigner — verify() will fail.
    const badSignature = await signKycProof(other, await ctx.kycVerifier.getAddress(), Number(network_.chainId), {
      wallet: investor1.address,
      level: LEVEL_INVESTOR,
      countryCode: 840,
      expiry,
    });

    await expect(
      sale.connect(investor1).invest(ethers.parseEther("100"), LEVEL_INVESTOR, 840, expiry, badSignature)
    ).to.be.revertedWithCustomError(sale, "KYCRequired");
  });

  it("allows refunds if the sale fails to reach its goal by the deadline", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, investor1 } = ctx;
    const { sale } = await createTestCampaign(ctx, { fundingGoal: ethers.parseEther("1000"), durationDays: 7 });
    const kyc1 = await kycInvestor(ctx, investor1);

    await usdg.connect(investor1).approve(await sale.getAddress(), ethers.parseEther("100"));
    await sale.connect(investor1).invest(ethers.parseEther("100"), kyc1.level, kyc1.countryCode, kyc1.expiry, kyc1.signature);

    await time.increase(8 * 24 * 3600); // past the 7-day deadline, goal not met
    await sale.closeSale();
    expect(await sale.state()).to.equal(2); // Failed

    const before = await usdg.balanceOf(investor1.address);
    await sale.connect(investor1).claimRefund();
    const after = await usdg.balanceOf(investor1.address);
    expect(after - before).to.equal(ethers.parseEther("100"));
  });

  it("splits raised USDG between the artist and the platform on withdrawArtistProceeds", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, investor1, artist, platformFeeRecipient } = ctx;
    const { sale } = await createTestCampaign(ctx, { fundingGoal: ethers.parseEther("1000") });
    const kyc1 = await kycInvestor(ctx, investor1);

    await usdg.connect(investor1).approve(await sale.getAddress(), ethers.parseEther("1000"));
    await sale.connect(investor1).invest(ethers.parseEther("1000"), kyc1.level, kyc1.countryCode, kyc1.expiry, kyc1.signature);
    expect(await sale.state()).to.equal(1); // Funded

    const platformBefore = await usdg.balanceOf(platformFeeRecipient.address);
    const artistBefore = await usdg.balanceOf(artist.address);
    await sale.connect(artist).withdrawArtistProceeds();
    const platformAfter = await usdg.balanceOf(platformFeeRecipient.address);
    const artistAfter = await usdg.balanceOf(artist.address);

    const platformCut = (ethers.parseEther("1000") * 250n) / 10000n; // default 2.5%
    expect(platformAfter - platformBefore).to.equal(platformCut);
    expect(artistAfter - artistBefore).to.equal(ethers.parseEther("1000") - platformCut);
  });
});

describe("DividendDistributor", function () {
  async function fundedCampaignWithTwoHolders(ctx: any) {
    const { usdg, investor1, investor2 } = ctx;
    const { sale, token, distributor } = await createTestCampaign(ctx, { fundingGoal: ethers.parseEther("1000") });
    const kyc1 = await kycInvestor(ctx, investor1);
    const kyc2 = await kycInvestor(ctx, investor2);

    await usdg.connect(investor1).approve(await sale.getAddress(), ethers.parseEther("600"));
    await sale.connect(investor1).invest(ethers.parseEther("600"), kyc1.level, kyc1.countryCode, kyc1.expiry, kyc1.signature);
    await usdg.connect(investor2).approve(await sale.getAddress(), ethers.parseEther("400"));
    await sale.connect(investor2).invest(ethers.parseEther("400"), kyc2.level, kyc2.countryCode, kyc2.expiry, kyc2.signature);

    await sale.connect(investor1).claimTokens();
    await sale.connect(investor2).claimTokens();

    return { sale, token, distributor };
  }

  it("distributes and claims dividends pro-rata by snapshot balance", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, artist, investor1, investor2 } = ctx;
    const { token, distributor } = await fundedCampaignWithTwoHolders(ctx);

    // Artist deposits 100 USDG of "earnings".
    await usdg.mint(artist.address, ethers.parseEther("100"));
    await usdg.connect(artist).approve(await distributor.getAddress(), ethers.parseEther("100"));
    await distributor.connect(artist).createDistributionWithSnapshot(await usdg.getAddress(), ethers.parseEther("100"), "Q1 streaming royalties");

    const distributionId = 1;
    const feeBps = await distributor.dividendFeeBps();

    const claimable1 = await distributor.getClaimableAmount(distributionId, investor1.address);
    const claimable2 = await distributor.getClaimableAmount(distributionId, investor2.address);

    // 60/40 split of 100 USDG minus the 1% claim fee.
    const gross1 = (ethers.parseEther("100") * 60n) / 100n;
    const fee1 = (gross1 * feeBps) / 10000n;
    expect(claimable1).to.equal(gross1 - fee1);

    const before1 = await usdg.balanceOf(investor1.address);
    await distributor.connect(investor1).claimDividend(distributionId);
    const after1 = await usdg.balanceOf(investor1.address);
    expect(after1 - before1).to.equal(claimable1);

    const before2 = await usdg.balanceOf(investor2.address);
    await distributor.connect(investor2).claimDividend(distributionId);
    const after2 = await usdg.balanceOf(investor2.address);
    expect(after2 - before2).to.equal(claimable2);
  });

  it("reverts a second claim of the same distribution", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, artist, investor1 } = ctx;
    const { distributor } = await fundedCampaignWithTwoHolders(ctx);

    await usdg.mint(artist.address, ethers.parseEther("50"));
    await usdg.connect(artist).approve(await distributor.getAddress(), ethers.parseEther("50"));
    await distributor.connect(artist).createDistributionWithSnapshot(await usdg.getAddress(), ethers.parseEther("50"), "round 1");

    await distributor.connect(investor1).claimDividend(1);
    await expect(distributor.connect(investor1).claimDividend(1)).to.be.revertedWithCustomError(distributor, "AlreadyClaimed");
  });

  it("only counts balance held AT the snapshot — a transfer after the snapshot doesn't change the payout", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, artist, investor1, investor2, other } = ctx;
    const { token, distributor } = await fundedCampaignWithTwoHolders(ctx);

    await usdg.mint(artist.address, ethers.parseEther("100"));
    await usdg.connect(artist).approve(await distributor.getAddress(), ethers.parseEther("100"));
    await distributor.connect(artist).createDistributionWithSnapshot(await usdg.getAddress(), ethers.parseEther("100"), "round 1");

    // investor1 transfers everything away AFTER the snapshot was taken —
    // KYC required on both sides for a plain transfer, so KYC `other` too.
    const kycOther = await kycInvestor(ctx, other);
    await ctx.kycVerifier.connect(other).registerWithProof(kycOther.level, kycOther.countryCode, kycOther.expiry, kycOther.signature);
    await token.connect(investor1).cacheKYC(other.address, kycOther.level, kycOther.countryCode, kycOther.expiry, kycOther.signature);
    const kyc1Again = await kycInvestor(ctx, investor1);
    await token.connect(investor1).cacheKYC(investor1.address, kyc1Again.level, kyc1Again.countryCode, kyc1Again.expiry, kyc1Again.signature);

    const balanceBeforeTransfer = await token.balanceOf(investor1.address);
    await token.connect(investor1).transfer(other.address, balanceBeforeTransfer);
    expect(await token.balanceOf(investor1.address)).to.equal(0);

    // Claimable amount for investor1 is still based on their balance AT the
    // snapshot, not their current (now zero) balance.
    const claimable1 = await distributor.getClaimableAmount(1, investor1.address);
    expect(claimable1).to.be.greaterThan(0);

    const before = await usdg.balanceOf(investor1.address);
    await distributor.connect(investor1).claimDividend(1);
    const after = await usdg.balanceOf(investor1.address);
    expect(after - before).to.equal(claimable1);
  });

  it("reclaims unclaimed funds only after expiry", async function () {
    const ctx = await loadFixture(deployFixture);
    const { usdg, artist } = ctx;
    const { distributor } = await fundedCampaignWithTwoHolders(ctx);

    await usdg.mint(artist.address, ethers.parseEther("100"));
    await usdg.connect(artist).approve(await distributor.getAddress(), ethers.parseEther("100"));
    await distributor.connect(artist).createDistributionWithSnapshot(await usdg.getAddress(), ethers.parseEther("100"), "unclaimed round");

    await expect(distributor.connect(artist).reclaimUnclaimed(1)).to.be.revertedWithCustomError(distributor, "DistributionNotExpired");

    await time.increase(366 * 24 * 3600); // past DIVIDEND_EXPIRATION (365 days)
    const before = await usdg.balanceOf(artist.address);
    await distributor.connect(artist).reclaimUnclaimed(1);
    const after = await usdg.balanceOf(artist.address);
    expect(after - before).to.equal(ethers.parseEther("100")); // nothing was claimed, full amount reclaimed
  });
});
