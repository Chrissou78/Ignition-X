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

  const factoryAddress = await factory.getAddress();
  const feeLockerAddress = await factory.feeLocker();

  console.log("LaunchFactory (v4, on-chain metadata) deployed at:", factoryAddress);
  console.log("New FeeLocker deployed at:", feeLockerAddress);
  console.log("---");
  console.log("Next steps:");
  console.log("1. Verify both contracts on Blockscout.");
  console.log("2. Update frontend/config/chains.ts -> factoryAddress for 'robinhood' (or testnet) to:", factoryAddress);
  console.log("3. Update indexer/src/config/chains.ts -> factoryAddress to match.");
  console.log("4. Update launchFactoryAbi in frontend/config/abis.ts to include the new createToken signature.");
  console.log("5. Restart the indexer so it picks up TokenLaunched events from the new factory.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
y