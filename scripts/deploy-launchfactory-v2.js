import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const Factory = await ethers.getContractFactory("LaunchFactory");
  const factory = await Factory.deploy(
    "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA", // uniswapFactory
    "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3", // positionManager
    "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73", // weth
    "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e", // admin
    "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e", // platformRecipient
    "0xCaf681a66D020601342297493863E78C959E5cb2"  // swapRouter
  );
  await factory.waitForDeployment();
  console.log("LaunchFactory deployed at:", await factory.getAddress());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
