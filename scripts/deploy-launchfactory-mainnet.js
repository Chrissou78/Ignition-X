// scripts/deploy-launchfactory-mainnet.js
import hre from "hardhat";

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function verifyWithRetry(address, constructorArguments, label, attempts = 3, delayMs = 20000) {
  for (let i = 1; i <= attempts; i++) {
    try {
      console.log(`Verifying ${label} (attempt ${i}/${attempts})...`);
      await hre.run("verify:verify", {
        address,
        constructorArguments,
      });
      console.log(`${label} verified successfully.`);
      return true;
    } catch (err) {
      const msg = err?.message ?? String(err);
      if (msg.toLowerCase().includes("already verified")) {
        console.log(`${label} was already verified.`);
        return true;
      }
      console.log(`${label} verification attempt ${i} failed: ${msg}`);
      if (i < attempts) {
        console.log(`Waiting ${delayMs / 1000}s before retry...`);
        await sleep(delayMs);
      }
    }
  }
  console.log(`${label} verification did not succeed after ${attempts} attempts — you can retry manually later.`);
  return false;
}

async function main() {
  // Hardhat 3: ethers is not on `hre` directly — connect to the network first.
  const connection = await hre.network.connect("robinhood");
  const { ethers } = connection;

  // --- Mainnet canonical addresses (Robinhood Chain, chainId 4663) ---
  const UNISWAP_FACTORY = "0x1f7d7550b1b028f7571e69a784071f0205fd2efa";
  const POSITION_MANAGER = "0x73991a25c818bf1f1128deaab1492d45638de0d3";
  const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";

  const ADMIN = "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e";
  const PLATFORM_RECIPIENT = "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e";

  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const balance = await ethers.provider.getBalance(deployer.address);

  console.log("Network:", network.name, "chainId:", network.chainId.toString());
  console.log("Deployer:", deployer.address);
  console.log("Deployer balance:", ethers.formatEther(balance), "ETH");
  console.log("---");
  console.log("Constructor args:");
  console.log("  uniswapFactory:   ", UNISWAP_FACTORY);
  console.log("  positionManager:  ", POSITION_MANAGER);
  console.log("  weth:             ", WETH);
  console.log("  admin:            ", ADMIN);
  console.log("  platformRecipient:", PLATFORM_RECIPIENT);
  console.log("---");

  const Factory = await ethers.getContractFactory("LaunchFactory");
  const deployTx = await Factory.getDeployTransaction(
    UNISWAP_FACTORY,
    POSITION_MANAGER,
    WETH,
    ADMIN,
    PLATFORM_RECIPIENT
  );

  const estGas = await ethers.provider.estimateGas({ ...deployTx, from: deployer.address });
  const feeData = await ethers.provider.getFeeData();
  const estCost = estGas * (feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n);

  console.log("Estimated deployment gas:", estGas.toString());
  console.log("Estimated max cost:", ethers.formatEther(estCost), "ETH");

  if (estCost > balance) {
    throw new Error(
      `Insufficient balance: need ~${ethers.formatEther(estCost)} ETH, have ${ethers.formatEther(balance)} ETH`
    );
  }

  console.log("---");
  console.log("Deploying LaunchFactory (this will also deploy FeeLocker internally)...");

  const factory = await Factory.deploy(
    UNISWAP_FACTORY,
    POSITION_MANAGER,
    WETH,
    ADMIN,
    PLATFORM_RECIPIENT
  );
  await factory.waitForDeployment();

  const factoryAddress = await factory.getAddress();
  const feeLockerAddress = await factory.feeLocker();
  const deployTxHash = factory.deploymentTransaction()?.hash;

  console.log("---");
  console.log("LaunchFactory deployed at:", factoryAddress);
  console.log("FeeLocker deployed at:    ", feeLockerAddress);
  console.log("Deployment tx hash:       ", deployTxHash);
  console.log("---");

  console.log("Waiting 30s for Blockscout to index both contracts before verifying...");
  await sleep(30000);

  const factoryVerified = await verifyWithRetry(
    factoryAddress,
    [UNISWAP_FACTORY, POSITION_MANAGER, WETH, ADMIN, PLATFORM_RECIPIENT],
    "LaunchFactory"
  );

  const feeLockerVerified = await verifyWithRetry(
    feeLockerAddress,
    [POSITION_MANAGER, PLATFORM_RECIPIENT, factoryAddress],
    "FeeLocker"
  );

  console.log("---");
  console.log("Summary:");
  console.log("  LaunchFactory:", factoryAddress, factoryVerified ? "(verified)" : "(NOT verified — retry manually)");
  console.log("  FeeLocker:    ", feeLockerAddress, feeLockerVerified ? "(verified)" : "(NOT verified — retry manually)");
  console.log("---");
  console.log("Next step: update frontend/config/chains.ts -> factoryAddress (mainnet) with:", factoryAddress);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
