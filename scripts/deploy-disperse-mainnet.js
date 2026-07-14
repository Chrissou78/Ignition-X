// scripts/deploy-disperse-mainnet.js
import hre from "hardhat";

const FEE_RECIPIENT = "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e"; // confirm before running
const FLAT_FEE_ETH = "0.001"; // confirm intended production fee

async function main() {
  const { ethers } = await hre.network.connect();
  const [deployer] = await ethers.getSigners();
  const flatFee = ethers.parseEther(FLAT_FEE_ETH);

  console.log("Network:", hre.network.name);
  console.log("Deployer:", deployer.address);
  console.log("Fee recipient:", FEE_RECIPIENT);
  console.log("Flat fee:", FLAT_FEE_ETH, "ETH");

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Deployer balance:", ethers.formatEther(balance), "ETH");

  const Disperse = await ethers.getContractFactory("DisperseFee");
  const disperse = await Disperse.deploy(FEE_RECIPIENT, flatFee);
  await disperse.waitForDeployment();

  console.log("DisperseFee deployed at:", await disperse.getAddress());
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
