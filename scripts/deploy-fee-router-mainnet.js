import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect("robinhood");
  const [deployer] = await ethers.getSigners();

  const SWAP_ROUTER = "0xcaf681a66d020601342297493863e78c959e5cb2";
  const FEE_RECIPIENT = "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e";
  const OWNER = "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e";

  console.log("Deployer:", deployer.address);
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Balance:", ethers.formatEther(balance), "ETH");

  const Factory = await ethers.getContractFactory("PlatformFeeRouter");
  const router = await Factory.deploy(SWAP_ROUTER, FEE_RECIPIENT, OWNER);
  await router.waitForDeployment();

  const address = await router.getAddress();
  console.log("PlatformFeeRouter deployed at:", address);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
