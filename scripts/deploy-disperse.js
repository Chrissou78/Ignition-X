// scripts/deploy-disperse.js
import hre from "hardhat";

const FEE_RECIPIENT = "0x16165dfAd7fd051868AfC80FB46585c2D6B49628";

async function main() {
  const { ethers } = await hre.network.connect();
  const [deployer] = await ethers.getSigners();
  const flatFee = ethers.parseEther("0.001");

  console.log("Deploying DisperseFee with:", deployer.address);
  const Disperse = await ethers.getContractFactory("DisperseFee");
  const disperse = await Disperse.deploy(FEE_RECIPIENT, flatFee, { gasLimit: 15_000_000 });
  await disperse.waitForDeployment();

  console.log("DisperseFee deployed at:", await disperse.getAddress());
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
