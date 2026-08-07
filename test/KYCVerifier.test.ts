import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

const DOMAIN_NAME = "HoodXchange KYC Verifier";
const DOMAIN_VERSION = "1";

async function deployFixture() {
  const [admin, trustedSigner, feeRecipient, wallet, other] = await ethers.getSigners();

  const KYCVerifier = await ethers.getContractFactory("KYCVerifier");
  const verifier = await KYCVerifier.deploy(admin.address, trustedSigner.address, feeRecipient.address);

  return { admin, trustedSigner, feeRecipient, wallet, other, verifier };
}

// Signs a KYCProof exactly the way the backend's /api/kyc/generate-proof
// route will — same typed-data shape the contract's manually-built domain
// separator expects, verified against KYCVerifier.sol's own hardcoded
// domain (name/version/chainId/verifyingContract).
async function signProof(
  signer: any,
  verifierAddress: string,
  chainId: number,
  proof: { wallet: string; level: number; countryCode: number; expiry: number }
) {
  const domain = { name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId, verifyingContract: verifierAddress };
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

describe("KYCVerifier", function () {
  describe("verify", function () {
    it("validates a correctly signed proof", async function () {
      const { trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      expect(await verifier.verify(wallet.address, 1, 840, expiry, signature)).to.equal(true);
    });

    it("rejects a proof signed by someone other than trustedSigner", async function () {
      const { other, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(other, await verifier.getAddress(), Number(network_.chainId), proof);

      expect(await verifier.verify(wallet.address, 1, 840, expiry, signature)).to.equal(false);
    });

    it("rejects a proof for a different wallet than the one it was signed for", async function () {
      const { trustedSigner, wallet, other, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      // Same signature, but checked against `other`'s address instead of `wallet`.
      expect(await verifier.verify(other.address, 1, 840, expiry, signature)).to.equal(false);
    });

    it("rejects a tampered level even with an otherwise-valid signature", async function () {
      const { trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      // Signed for level 1 (Investor), checked against level 2 (Artist).
      expect(await verifier.verify(wallet.address, 2, 840, expiry, signature)).to.equal(false);
    });

    it("returns false once expiry has passed", async function () {
      const { trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 100;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      await time.increase(200);
      expect(await verifier.verify(wallet.address, 1, 840, expiry, signature)).to.equal(false);
    });
  });

  describe("verifyWithMinLevel", function () {
    it("rejects a proof below the required minimum level", async function () {
      const { trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry }; // Investor
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      expect(await verifier.verifyWithMinLevel(wallet.address, 1, 840, expiry, signature, 2)).to.equal(false); // needs Artist
    });

    it("accepts a proof at or above the required minimum level", async function () {
      const { trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 2, countryCode: 840, expiry }; // Artist
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      expect(await verifier.verifyWithMinLevel(wallet.address, 2, 840, expiry, signature, 1)).to.equal(true);
    });
  });

  describe("registerWithProof", function () {
    it("registers with a valid proof and zero fee by default", async function () {
      const { trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      await expect(verifier.connect(wallet).registerWithProof(1, 840, expiry, signature))
        .to.emit(verifier, "WalletRegistered")
        .withArgs(wallet.address, 1, 840, 0n);

      expect(await verifier.isRegistered(wallet.address)).to.equal(true);
    });

    it("reverts registerWithProof for an invalid signature", async function () {
      const { other, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(other, await verifier.getAddress(), Number(network_.chainId), proof);

      await expect(verifier.connect(wallet).registerWithProof(1, 840, expiry, signature)).to.be.revertedWithCustomError(
        verifier,
        "InvalidSignature"
      );
    });

    it("reverts registerWithProof for level 0 or above LEVEL_ARTIST", async function () {
      const { trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 3, countryCode: 840, expiry };
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      await expect(verifier.connect(wallet).registerWithProof(3, 840, expiry, signature)).to.be.revertedWithCustomError(
        verifier,
        "InvalidLevel"
      );
    });

    it("requires msg.value >= registrationFee when a fee is set", async function () {
      const { admin, trustedSigner, wallet, verifier } = await loadFixture(deployFixture);
      await verifier.connect(admin).setRegistrationFee(ethers.parseEther("0.01"));

      const network_ = await ethers.provider.getNetwork();
      const expiry = (await time.latest()) + 3600;
      const proof = { wallet: wallet.address, level: 1, countryCode: 840, expiry };
      const signature = await signProof(trustedSigner, await verifier.getAddress(), Number(network_.chainId), proof);

      await expect(
        verifier.connect(wallet).registerWithProof(1, 840, expiry, signature, { value: 0 })
      ).to.be.revertedWithCustomError(verifier, "InsufficientFee");

      await expect(
        verifier.connect(wallet).registerWithProof(1, 840, expiry, signature, { value: ethers.parseEther("0.01") })
      ).to.emit(verifier, "WalletRegistered");
    });
  });

  describe("admin", function () {
    it("only the owner can change the trusted signer", async function () {
      const { wallet, other, verifier } = await loadFixture(deployFixture);
      await expect(verifier.connect(wallet).setTrustedSigner(other.address)).to.be.revertedWithCustomError(
        verifier,
        "OwnableUnauthorizedAccount"
      );
    });

    it("rejects a zero address for trustedSigner/feeRecipient", async function () {
      const { admin, verifier } = await loadFixture(deployFixture);
      await expect(verifier.connect(admin).setTrustedSigner(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        verifier,
        "ZeroAddress"
      );
      await expect(verifier.connect(admin).setFeeRecipient(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        verifier,
        "ZeroAddress"
      );
    });
  });
});
