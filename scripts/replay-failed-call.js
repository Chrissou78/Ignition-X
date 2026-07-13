// scripts/replay-failed-call.js
import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const LAUNCH_FACTORY = "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd";

  const [signer] = await ethers.getSigners();
  const launchFactory = await ethers.getContractAt("LaunchFactory", LAUNCH_FACTORY, signer);

  try {
    await launchFactory.createToken.staticCall("Test Token", "TEST", {
      value: 0,
    });
    console.log("Static call succeeded — unexpected, since the real tx reverted.");
  } catch (err) {
    console.log("Revert data:", err.data);
    console.log("Revert reason (if decoded):", err.reason);
    console.log("Full error:", err);
  }
}

main();
