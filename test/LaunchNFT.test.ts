import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture } = networkHelpers;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function emptyInfo(overrides: Partial<{ baseURI: string; coverImage: string; description: string; royaltyBps: number }> = {}) {
  return {
    deployer: ZERO_ADDRESS, // overwritten by the factory
    baseURI: overrides.baseURI ?? "ipfs://collection/",
    coverImage: overrides.coverImage ?? "ipfs://cover.png",
    description: overrides.description ?? "A test collection",
    royaltyBps: overrides.royaltyBps ?? 500,
  };
}

async function deployFixture() {
  const [admin, platformRecipient, creator, buyer, other] = await ethers.getSigners();

  const LaunchNFT = await ethers.getContractFactory("LaunchNFT");
  const implementation = await LaunchNFT.deploy();

  const Factory = await ethers.getContractFactory("LaunchNFTFactory");
  const factory = await Factory.deploy(await implementation.getAddress(), admin.address, platformRecipient.address);

  return { admin, platformRecipient, creator, buyer, other, implementation, factory };
}

async function createCollection(
  factory: any,
  creator: any,
  overrides: Partial<{ maxSupply: number; mintPrice: bigint; maxPerWallet: number; royaltyBps: number }> = {}
) {
  const maxSupply = overrides.maxSupply ?? 10;
  const mintPrice = overrides.mintPrice ?? ethers.parseEther("0.01");
  const maxPerWallet = overrides.maxPerWallet ?? 0;
  const info = emptyInfo({ royaltyBps: overrides.royaltyBps });

  const tx = await factory
    .connect(creator)
    .createCollection("Test Collection", "TEST", maxSupply, mintPrice, maxPerWallet, info);
  const receipt = await tx.wait();

  const event = receipt!.logs
    .map((log: any) => {
      try {
        return factory.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((e: any) => e?.name === "CollectionLaunched");

  const collectionAddress = event!.args.collection as string;
  const collection = await ethers.getContractAt("LaunchNFT", collectionAddress);
  return { collection, mintPrice, maxSupply };
}

describe("LaunchNFT", function () {
  describe("clone initialization security", function () {
    it("reverts if initialize() is called directly on the implementation contract", async function () {
      const { implementation, creator } = await loadFixture(deployFixture);
      await expect(
        implementation.initialize("X", "X", 10, 0, 0, emptyInfo())
      ).to.be.revertedWithCustomError(implementation, "InvalidInitialization");
    });

    it("reverts if a clone's initialize() is called a second time", async function () {
      const { factory, creator } = await loadFixture(deployFixture);
      const { collection } = await createCollection(factory, creator);
      await expect(
        collection.initialize("X", "X", 10, 0, 0, emptyInfo())
      ).to.be.revertedWithCustomError(collection, "InvalidInitialization");
    });
  });

  describe("minting", function () {
    it("mints at the fixed price and emits Minted", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection, mintPrice } = await createCollection(factory, creator);

      await expect(collection.connect(buyer).mint(1, { value: mintPrice }))
        .to.emit(collection, "Minted")
        .withArgs(buyer.address, 0, mintPrice);

      expect(await collection.ownerOf(0)).to.equal(buyer.address);
      expect(await collection.totalMinted()).to.equal(1);
    });

    it("mints multiple in one call at quantity * price", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection, mintPrice } = await createCollection(factory, creator);

      await collection.connect(buyer).mint(3, { value: mintPrice * 3n });
      expect(await collection.totalMinted()).to.equal(3);
      expect(await collection.ownerOf(0)).to.equal(buyer.address);
      expect(await collection.ownerOf(2)).to.equal(buyer.address);
    });

    it("reverts on incorrect payment", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection, mintPrice } = await createCollection(factory, creator);
      await expect(
        collection.connect(buyer).mint(1, { value: mintPrice - 1n })
      ).to.be.revertedWithCustomError(collection, "IncorrectPayment");
    });

    it("reverts once maxSupply is exhausted", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection, mintPrice, maxSupply } = await createCollection(factory, creator, { maxSupply: 2 });

      await collection.connect(buyer).mint(2, { value: mintPrice * 2n });
      await expect(
        collection.connect(buyer).mint(1, { value: mintPrice })
      ).to.be.revertedWithCustomError(collection, "SoldOut");
    });

    it("enforces the optional per-wallet cap", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection, mintPrice } = await createCollection(factory, creator, { maxPerWallet: 1 });

      await collection.connect(buyer).mint(1, { value: mintPrice });
      await expect(
        collection.connect(buyer).mint(1, { value: mintPrice })
      ).to.be.revertedWithCustomError(collection, "WalletCapReached");
    });

    it("reverts on a zero quantity mint", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection } = await createCollection(factory, creator);
      await expect(collection.connect(buyer).mint(0, { value: 0 })).to.be.revertedWithCustomError(
        collection,
        "ZeroQuantity"
      );
    });

    it("forwards mint proceeds to the creator via the factory when platformMintFeeBps is 0", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection, mintPrice } = await createCollection(factory, creator);

      const before = await ethers.provider.getBalance(creator.address);
      await collection.connect(buyer).mint(1, { value: mintPrice });
      const after = await ethers.provider.getBalance(creator.address);
      expect(after - before).to.equal(mintPrice);
    });

    it("splits mint proceeds between platform and creator when platformMintFeeBps is set", async function () {
      const { factory, admin, platformRecipient, creator, buyer } = await loadFixture(deployFixture);
      await factory.connect(admin).setPlatformMintFeeBps(1000); // 10%
      const { collection, mintPrice } = await createCollection(factory, creator);

      const creatorBefore = await ethers.provider.getBalance(creator.address);
      const platformBefore = await ethers.provider.getBalance(platformRecipient.address);
      await collection.connect(buyer).mint(1, { value: mintPrice });
      const creatorAfter = await ethers.provider.getBalance(creator.address);
      const platformAfter = await ethers.provider.getBalance(platformRecipient.address);

      const expectedPlatformCut = (mintPrice * 1000n) / 10000n;
      expect(platformAfter - platformBefore).to.equal(expectedPlatformCut);
      expect(creatorAfter - creatorBefore).to.equal(mintPrice - expectedPlatformCut);
    });
  });

  describe("metadata and royalties", function () {
    it("builds tokenURI from baseURI + tokenId + .json", async function () {
      const { factory, creator, buyer } = await loadFixture(deployFixture);
      const { collection, mintPrice } = await createCollection(factory, creator, {});
      await collection.connect(buyer).mint(1, { value: mintPrice });
      expect(await collection.tokenURI(0)).to.equal("ipfs://collection/0.json");
    });

    it("overwrites the deployer field server-side regardless of client input", async function () {
      const { factory, creator } = await loadFixture(deployFixture);
      const { collection } = await createCollection(factory, creator);
      const info = await collection.getCollectionInfo();
      expect(info.deployer).to.equal(creator.address);
    });

    it("reports royaltyInfo per EIP-2981, paid to the deployer", async function () {
      const { factory, creator } = await loadFixture(deployFixture);
      const { collection } = await createCollection(factory, creator, { royaltyBps: 500 }); // 5%
      const [recipient, amount] = await collection.royaltyInfo(0, ethers.parseEther("1"));
      expect(recipient).to.equal(creator.address);
      expect(amount).to.equal(ethers.parseEther("0.05"));
    });

    it("supports the ERC2981 interface", async function () {
      const { factory, creator } = await loadFixture(deployFixture);
      const { collection } = await createCollection(factory, creator);
      // ERC2981 interface id
      expect(await collection.supportsInterface("0x2a55205a")).to.equal(true);
    });
  });
});

describe("LaunchNFTFactory", function () {
  describe("createCollection", function () {
    it("rejects a royalty above MAX_ROYALTY_BPS", async function () {
      const { factory, creator } = await loadFixture(deployFixture);
      await expect(
        factory.connect(creator).createCollection("X", "X", 10, 0, 0, emptyInfo({ royaltyBps: 1001 }))
      ).to.be.revertedWithCustomError(factory, "RoyaltyTooHigh");
    });

    it("rejects a duplicate name+symbol combination", async function () {
      const { factory, creator, other } = await loadFixture(deployFixture);
      await factory.connect(creator).createCollection("Same", "SYM", 10, 0, 0, emptyInfo());
      await expect(
        factory.connect(other).createCollection("Same", "SYM", 10, 0, 0, emptyInfo())
      ).to.be.revertedWithCustomError(factory, "NameTaken");
    });

    it("enforces the launch cooldown per wallet", async function () {
      const { factory, creator } = await loadFixture(deployFixture);
      await factory.connect(creator).createCollection("A", "A", 10, 0, 0, emptyInfo());
      await expect(
        factory.connect(creator).createCollection("B", "B", 10, 0, 0, emptyInfo())
      ).to.be.revertedWithCustomError(factory, "CooldownActive");
    });

    it("predicts the same address createCollection later deploys to", async function () {
      const { factory, creator } = await loadFixture(deployFixture);
      const predicted = await factory.predictCollectionAddress(creator.address, "Pred", "PRD");
      const tx = await factory.connect(creator).createCollection("Pred", "PRD", 10, 0, 0, emptyInfo());
      const receipt = await tx.wait();
      const event = receipt!.logs
        .map((log: any) => {
          try {
            return factory.interface.parseLog(log);
          } catch {
            return null;
          }
        })
        .find((e: any) => e?.name === "CollectionLaunched");
      expect(event!.args.collection).to.equal(predicted);
    });
  });

  describe("createCollection — creation fee", function () {
    it("forwards a nonzero creation fee straight to platformRecipient, nothing stuck in the factory", async function () {
      const { factory, admin, platformRecipient, creator } = await loadFixture(deployFixture);
      const fee = ethers.parseEther("0.05");
      await factory.connect(admin).setCollectionCreationFee(fee);

      const recipientBefore = await ethers.provider.getBalance(platformRecipient.address);
      await factory.connect(creator).createCollection("Fee", "FEE", 10, 0, 0, emptyInfo(), { value: fee });

      expect(await ethers.provider.getBalance(platformRecipient.address)).to.equal(recipientBefore + fee);
      expect(await ethers.provider.getBalance(await factory.getAddress())).to.equal(0);
    });

    it("forwards an overpaid creation fee in full too — no leftover balance", async function () {
      const { factory, admin, platformRecipient, creator } = await loadFixture(deployFixture);
      const fee = ethers.parseEther("0.05");
      const overpay = ethers.parseEther("0.08");
      await factory.connect(admin).setCollectionCreationFee(fee);

      const recipientBefore = await ethers.provider.getBalance(platformRecipient.address);
      await factory.connect(creator).createCollection("Over", "OVR", 10, 0, 0, emptyInfo(), { value: overpay });

      expect(await ethers.provider.getBalance(platformRecipient.address)).to.equal(recipientBefore + overpay);
      expect(await ethers.provider.getBalance(await factory.getAddress())).to.equal(0);
    });
  });

  describe("receiveMintProceeds", function () {
    it("reverts a direct call from an address that isn't a registered collection", async function () {
      const { factory, other } = await loadFixture(deployFixture);
      await expect(
        factory.connect(other).receiveMintProceeds(other.address, { value: ethers.parseEther("1") })
      ).to.be.revertedWithCustomError(factory, "NotACollection");
    });
  });

  describe("admin", function () {
    it("only the owner can change the platform recipient", async function () {
      const { factory, creator, other } = await loadFixture(deployFixture);
      await expect(factory.connect(creator).setPlatformRecipient(other.address)).to.be.revertedWithCustomError(
        factory,
        "OwnableUnauthorizedAccount"
      );
    });

    it("caps platformMintFeeBps at 2000", async function () {
      const { factory, admin } = await loadFixture(deployFixture);
      await expect(factory.connect(admin).setPlatformMintFeeBps(2001)).to.be.revertedWithCustomError(
        factory,
        "FeeTooHigh"
      );
    });
  });
});

describe("LaunchNFTFactory — name/symbol uniqueness key", function () {
  it("does not let one name+symbol pair collide with a differently-split pair", async function () {
    const { factory, creator, other } = await loadFixture(deployFixture);
    // Under abi.encodePacked these two hash identically ("ab"+"c" == "a"+"bc");
    // both must be independently creatable.
    await factory.connect(creator).createCollection("ab", "c", 10, 0, 0, emptyInfo());
    await factory.connect(other).createCollection("a", "bc", 10, 0, 0, emptyInfo());
  });
});

describe("LaunchNFT — metadata mutability", function () {
  it("lets the creator repoint baseURI (delayed reveal), changing tokenURI", async function () {
    const { factory, creator, buyer } = await loadFixture(deployFixture);
    const { collection, mintPrice } = await createCollection(factory, creator);
    await collection.connect(buyer).mint(1, { value: mintPrice });

    expect(await collection.tokenURI(0)).to.equal("ipfs://collection/0.json");

    await expect(collection.connect(creator).setBaseURI("ipfs://revealed/"))
      .to.emit(collection, "BaseURIUpdated")
      .withArgs("ipfs://revealed/");

    expect(await collection.tokenURI(0)).to.equal("ipfs://revealed/0.json");
  });

  it("only the creator can repoint baseURI — not the platform admin, not a holder", async function () {
    const { factory, admin, creator, buyer } = await loadFixture(deployFixture);
    const { collection, mintPrice } = await createCollection(factory, creator);
    await collection.connect(buyer).mint(1, { value: mintPrice });

    await expect(collection.connect(buyer).setBaseURI("ipfs://evil/")).to.be.revertedWithCustomError(collection, "NotDeployer");
    await expect(collection.connect(admin).setBaseURI("ipfs://evil/")).to.be.revertedWithCustomError(collection, "NotDeployer");
  });

  it("freezeMetadata permanently locks baseURI", async function () {
    const { factory, creator } = await loadFixture(deployFixture);
    const { collection } = await createCollection(factory, creator);

    expect(await collection.metadataFrozen()).to.equal(false);
    await expect(collection.connect(creator).freezeMetadata()).to.emit(collection, "MetadataFrozen");
    expect(await collection.metadataFrozen()).to.equal(true);

    await expect(collection.connect(creator).setBaseURI("ipfs://after/")).to.be.revertedWithCustomError(collection, "MetadataIsFrozen");
    await expect(collection.connect(creator).freezeMetadata()).to.be.revertedWithCustomError(collection, "MetadataIsFrozen");
  });

  it("only the creator can freeze", async function () {
    const { factory, admin, creator } = await loadFixture(deployFixture);
    const { collection } = await createCollection(factory, creator);
    await expect(collection.connect(admin).freezeMetadata()).to.be.revertedWithCustomError(collection, "NotDeployer");
  });
});
