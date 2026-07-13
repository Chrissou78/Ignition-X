// scripts/deploy-launchfactory.js
import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const UNISWAP_FACTORY = "0x19af36108D7c16026e37e7973274a0Ba1FD46380";
  const POSITION_MANAGER = "0x7C9A1a734CC321B2fA96064733a2b74d748EFa2e";
  const WETH9 = "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9";
  const ADMIN = "0x16165dfAd7fd051868AfC80FB46585c2D6B49628";
  const PLATFORM_RECIPIENT = ADMIN; // replace with your actual fee-recipient address

  const LaunchFactory = await ethers.getContractFactory("LaunchFactory");

  const launchFactory = await LaunchFactory.deploy(
    UNISWAP_FACTORY,
    POSITION_MANAGER,
    WETH9,
    ADMIN,
    PLATFORM_RECIPIENT,
    { gasLimit: 15_000_000 }
  );

  await launchFactory.waitForDeployment();

  const address = await launchFactory.getAddress();
  console.log("LaunchFactory deployed at:", address);

  const feeLockerAddress = await launchFactory.feeLocker();
  console.log("FeeLocker deployed at:", feeLockerAddress);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
