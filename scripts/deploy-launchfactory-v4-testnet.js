import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const Factory = await ethers.getContractFactory("LaunchFactory");
  const factory = await Factory.deploy(
    "0x19af36108D7c16026e37e7973274a0Ba1FD46380", // uniswapFactory (testnet)
    "0x7C9A1a734CC321B2fA96064733a2b74d748EFa2e", // positionManager (testnet)
    "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9", // weth (testnet)
    "0x16165dfAd7fd051868AfC80FB46585c2D6B49628", // admin (testnet owner)
    "0x16165dfAd7fd051868AfC80FB46585c2D6B49628", // platformRecipient (testnet owner)
    "0x11B486c5cA62331F06C21cc84AB15Fd2676035d0"  // swapRouter (testnet, verified live via getCode)
  );
  await factory.waitForDeployment();

  const factoryAddress = await factory.getAddress();
  const feeLockerAddress = await factory.feeLocker();

  console.log("=== LaunchFactory v4 (on-chain metadata) — TESTNET ===");
  console.log("Factory deployed at:", factoryAddress);
  console.log("New FeeLocker deployed at:", feeLockerAddress);
  console.log("---");
  console.log("Next steps:");
  console.log("1. Verify both contracts on the testnet Blockscout explorer.");
  console.log("2. Update frontend/config/chains.ts -> 'robinhood-testnet': factoryAddress =", factoryAddress, ", feeLockerAddress =", feeLockerAddress);
  console.log("3. Also fix wethAddress for 'robinhood-testnet' in chains.ts to: 0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9");
  console.log("4. Update indexer/src/config/chains.ts -> factoryAddress to match.");
  console.log("5. Confirm launchFactoryAbi in frontend/config/abis.ts already includes the new createToken(info) signature.");
  console.log("6. Restart the indexer so it picks up TokenLaunched events from the new factory.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
