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
  const [admin, platformRecipient, creator, seller, buyer, other] = await ethers.getSigners();

  const LaunchNFT = await ethers.getContractFactory("LaunchNFT");
  const implementation = await LaunchNFT.deploy();

  const NFTFactory = await ethers.getContractFactory("LaunchNFTFactory");
  const nftFactory = await NFTFactory.deploy(await implementation.getAddress(), admin.address, platformRecipient.address);

  const Marketplace = await ethers.getContractFactory("NFTMarketplace");
  const marketplace = await Marketplace.deploy(admin.address, platformRecipient.address);

  // 5% royalty to the creator on every collection used in these tests.
  const tx = await nftFactory.connect(creator).createCollection("Royalty Test", "ROY", 10, 0, 0, emptyInfo(500), 0);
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

  // Seller mints tokenId 0 for free (mintPrice = 0) and approves the marketplace.
  await collection.connect(seller).mint(1, { value: 0 });
  await collection.connect(seller).setApprovalForAll(await marketplace.getAddress(), true);

  return { admin, platformRecipient, creator, seller, buyer, other, collection, marketplace };
}

describe("NFTMarketplace", function () {
  describe("listing and buying", function () {
    it("lists, buys, transfers the NFT, and splits royalty/platform/seller correctly", async function () {
      const { platformRecipient, creator, seller, buyer, collection, marketplace } = await loadFixture(deployFixture);
      const price = ethers.parseEther("1");

      await expect(marketplace.connect(seller).list(await collection.getAddress(), 0, price))
        .to.emit(marketplace, "Listed")
        .withArgs(1, await collection.getAddress(), 0, seller.address, price);

      const creatorBefore = await ethers.provider.getBalance(creator.address);
      const platformBefore = await ethers.provider.getBalance(platformRecipient.address);
      const sellerBefore = await ethers.provider.getBalance(seller.address);

      await expect(marketplace.connect(buyer).buy(1, { value: price }))
        .to.emit(marketplace, "Sold")
        .withArgs(1, buyer.address, price, ethers.parseEther("0.05"), ethers.parseEther("0.025"));

      expect(await collection.ownerOf(0)).to.equal(buyer.address);

      const creatorAfter = await ethers.provider.getBalance(creator.address);
      const platformAfter = await ethers.provider.getBalance(platformRecipient.address);
      const sellerAfter = await ethers.provider.getBalance(seller.address);

      expect(creatorAfter - creatorBefore).to.equal(ethers.parseEther("0.05")); // 5% royalty
      expect(platformAfter - platformBefore).to.equal(ethers.parseEther("0.025")); // 2.5% platform fee
      expect(sellerAfter - sellerBefore).to.equal(price - ethers.parseEther("0.05") - ethers.parseEther("0.025"));
    });

    it("reverts a buy with the wrong payment amount", async function () {
      const { seller, buyer, collection, marketplace } = await loadFixture(deployFixture);
      const price = ethers.parseEther("1");
      await marketplace.connect(seller).list(await collection.getAddress(), 0, price);
      await expect(
        marketplace.connect(buyer).buy(1, { value: price - 1n })
      ).to.be.revertedWithCustomError(marketplace, "IncorrectPayment");
    });

    it("reverts buying an inactive (cancelled) listing", async function () {
      const { seller, buyer, collection, marketplace } = await loadFixture(deployFixture);
      const price = ethers.parseEther("1");
      await marketplace.connect(seller).list(await collection.getAddress(), 0, price);
      await marketplace.connect(seller).cancelListing(1);
      await expect(
        marketplace.connect(buyer).buy(1, { value: price })
      ).to.be.revertedWithCustomError(marketplace, "ListingNotActive");
    });

    it("re-checks ownership at buy time — reverts if the seller no longer owns the token", async function () {
      const { seller, buyer, other, collection, marketplace } = await loadFixture(deployFixture);
      const price = ethers.parseEther("1");
      await marketplace.connect(seller).list(await collection.getAddress(), 0, price);
      // Seller transfers the NFT away without cancelling the listing.
      await collection.connect(seller).transferFrom(seller.address, other.address, 0);
      await expect(
        marketplace.connect(buyer).buy(1, { value: price })
      ).to.be.revertedWithCustomError(marketplace, "NotOwner");
    });

    it("reverts listing the same token twice while a listing is active", async function () {
      const { seller, collection, marketplace } = await loadFixture(deployFixture);
      await marketplace.connect(seller).list(await collection.getAddress(), 0, ethers.parseEther("1"));
      await expect(
        marketplace.connect(seller).list(await collection.getAddress(), 0, ethers.parseEther("2"))
      ).to.be.revertedWithCustomError(marketplace, "AlreadyListed");
    });

    it("reverts listing without prior approval", async function () {
      const { seller, buyer, collection, marketplace } = await loadFixture(deployFixture);
      await collection.connect(buyer).mint(1, { value: 0 });
      // buyer owns tokenId 1 but never approved the marketplace
      await expect(
        marketplace.connect(buyer).list(await collection.getAddress(), 1, ethers.parseEther("1"))
      ).to.be.revertedWithCustomError(marketplace, "NotApproved");
    });

    it("only the seller or the token's current owner can cancel a listing", async function () {
      const { seller, buyer, other, collection, marketplace } = await loadFixture(deployFixture);
      await marketplace.connect(seller).list(await collection.getAddress(), 0, ethers.parseEther("1"));
      // buyer here is neither the original lister nor the current owner (seller still holds it) — rejected.
      await expect(marketplace.connect(buyer).cancelListing(1)).to.be.revertedWithCustomError(marketplace, "NotSeller");
      void other;
    });

    it("lets the CURRENT owner clear a stale listing after an off-marketplace transfer, even though they never listed it", async function () {
      const { seller, buyer, other, collection, marketplace } = await loadFixture(deployFixture);
      const collectionAddr = await collection.getAddress();
      await marketplace.connect(seller).list(collectionAddr, 0, ethers.parseEther("1"));

      // Seller gifts the NFT directly (not through the marketplace) —
      // buy() would now correctly reject this stale listing, but before
      // this fix only `seller` (who no longer owns it) could ever cancel
      // it, permanently blocking `buyer` (the real new owner) from
      // listing the same token.
      await collection.connect(seller).transferFrom(seller.address, buyer.address, 0);

      // An unrelated third party still can't touch it.
      await expect(marketplace.connect(other).cancelListing(1)).to.be.revertedWithCustomError(marketplace, "NotSeller");

      // The actual current owner can clear it themselves.
      await expect(marketplace.connect(buyer).cancelListing(1)).to.emit(marketplace, "ListingCancelled").withArgs(1);

      // ...and can now list it for real, which was impossible while the stale slot was occupied.
      await collection.connect(buyer).setApprovalForAll(await marketplace.getAddress(), true);
      await expect(marketplace.connect(buyer).list(collectionAddr, 0, ethers.parseEther("2")))
        .to.emit(marketplace, "Listed")
        .withArgs(2, collectionAddr, 0, buyer.address, ethers.parseEther("2"));
    });
  });

  describe("offers", function () {
    it("escrows the offer amount and refunds on cancel", async function () {
      const { buyer, collection, marketplace } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("0.5");
      const expiresAt = (await time.latest()) + 3600;

      await marketplace.connect(buyer).makeOffer(await collection.getAddress(), 0, expiresAt, { value: amount });
      const before = await ethers.provider.getBalance(buyer.address);
      const tx = await marketplace.connect(buyer).cancelOffer(1);
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;
      const after = await ethers.provider.getBalance(buyer.address);
      expect(after - before + gasCost).to.equal(amount);
    });

    it("accepts an offer, transfers the NFT, splits proceeds, and cancels any stale listing", async function () {
      const { platformRecipient, creator, seller, buyer, collection, marketplace } = await loadFixture(deployFixture);
      const listPrice = ethers.parseEther("2");
      const offerAmount = ethers.parseEther("1");
      const expiresAt = (await time.latest()) + 3600;

      await marketplace.connect(seller).list(await collection.getAddress(), 0, listPrice);
      await marketplace.connect(buyer).makeOffer(await collection.getAddress(), 0, expiresAt, { value: offerAmount });

      const sellerBefore = await ethers.provider.getBalance(seller.address);
      const tx = await marketplace.connect(seller).acceptOffer(1);
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;
      const sellerAfter = await ethers.provider.getBalance(seller.address);

      expect(await collection.ownerOf(0)).to.equal(buyer.address);
      const royalty = (offerAmount * 500n) / 10000n;
      const platformCut = (offerAmount * 250n) / 10000n;
      // seller is the one paying gas for this tx, so add it back before
      // comparing against the pure proceeds split (same pattern as the
      // "escrows the offer amount and refunds on cancel" test above).
      expect(sellerAfter - sellerBefore + gasCost).to.equal(offerAmount - royalty - platformCut);

      // The stale listing (id 1) must no longer be active/buyable.
      const listing = await marketplace.listings(1);
      expect(listing.active).to.equal(false);
    });

    it("reverts accepting an expired offer", async function () {
      const { seller, buyer, collection, marketplace } = await loadFixture(deployFixture);
      const expiresAt = (await time.latest()) + 100;
      await marketplace.connect(buyer).makeOffer(await collection.getAddress(), 0, expiresAt, { value: ethers.parseEther("1") });
      await time.increase(200);
      await expect(marketplace.connect(seller).acceptOffer(1)).to.be.revertedWithCustomError(marketplace, "OfferExpired");
    });
  });

  describe("admin", function () {
    it("caps platformFeeBps at MAX_PLATFORM_FEE_BPS", async function () {
      const { admin, marketplace } = await loadFixture(deployFixture);
      await expect(marketplace.connect(admin).setPlatformFeeBps(1001)).to.be.revertedWithCustomError(
        marketplace,
        "FeeTooHigh"
      );
    });

    it("only the owner can change the platform fee", async function () {
      const { seller, marketplace } = await loadFixture(deployFixture);
      await expect(marketplace.connect(seller).setPlatformFeeBps(100)).to.be.revertedWithCustomError(
        marketplace,
        "OwnableUnauthorizedAccount"
      );
    });
  });
});
