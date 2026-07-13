// scripts/test-create-token.js
import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const LAUNCH_FACTORY = "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd";

  const [signer] = await ethers.getSigners();
  const launchFactory = await ethers.getContractAt("LaunchFactory", LAUNCH_FACTORY, signer);

  const tx = await launchFactory.createToken("Test Token", "TEST", {
    gasLimit: 10_000_000,
    value: 0, // launchFee defaults to 0 ether per the contract, so this should be fine
  });

  const receipt = await tx.wait();
  console.log("Transaction hash:", receipt.hash);

  const event = receipt.logs
    .map((log) => {
      try {
        return launchFactory.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((parsed) => parsed && parsed.name === "TokenLaunched");

  if (event) {
    console.log("Token launched:", {
      token: event.args.token,
      pool: event.args.pool,
      nftTokenId: event.args.nftTokenId.toString(),
      positionId: event.args.positionId.toString(),
    });
  } else {
    console.log("TokenLaunched event not found in logs — check receipt manually.");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
