import hre from "hardhat";

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function verifyWithRetry(address, constructorArguments, label, attempts = 3, delayMs = 20000) {
  for (let i = 1; i <= attempts; i++) {
    try {
      console.log(`Verifying ${label} (attempt ${i}/${attempts})...`);
      await hre.run("verify:verify", { address, constructorArguments });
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
  console.log(`${label} verification did not succeed after ${attempts} attempts — retry manually later.`);
  return false;
}

async function main() {
  const connection = await hre.network.connect("robinhood");
  const { ethers } = connection;

  // --- Mainnet canonical addresses (Robinhood Chain, chainId 4663) ---
  const POSITION_MANAGER = "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3";
  const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
  const FEE_RECIPIENT = "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e";
  const OWNER = "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e";

  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const balance = await ethers.provider.getBalance(deployer.address);

  console.log("Network:", network.name, "chainId:", network.chainId.toString());
  console.log("Deployer:", deployer.address);
  console.log("Deployer balance:", ethers.formatEther(balance), "ETH");
  console.log("---");
  console.log("Constructor args:");
  console.log("  positionManager:", POSITION_MANAGER);
  console.log("  weth:           ", WETH);
  console.log("  feeRecipient:   ", FEE_RECIPIENT);
  console.log("  owner:          ", OWNER);
  console.log("---");

  const Factory = await ethers.getContractFactory("LiquidityFeeRouter");
  const deployTx = await Factory.getDeployTransaction(POSITION_MANAGER, WETH, FEE_RECIPIENT, OWNER);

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
  console.log("Deploying LiquidityFeeRouter...");

  const router = await Factory.deploy(POSITION_MANAGER, WETH, FEE_RECIPIENT, OWNER);
  await router.waitForDeployment();

  const address = await router.getAddress();
  const deployTxHash = router.deploymentTransaction()?.hash;

  console.log("---");
  console.log("LiquidityFeeRouter deployed at:", address);
  console.log("Deployment tx hash:            ", deployTxHash);
  console.log("---");

  console.log("Waiting 30s for Blockscout to index the contract before verifying...");
  await sleep(30000);

  const verified = await verifyWithRetry(
    address,
    [POSITION_MANAGER, WETH, FEE_RECIPIENT, OWNER],
    "LiquidityFeeRouter"
  );

  console.log("---");
  console.log("Summary:");
  console.log("  LiquidityFeeRouter:", address, verified ? "(verified)" : "(NOT verified — retry manually)");
  console.log("---");
  console.log("Next step: add `liquidityFeeRouterAddress:", `"${address}",`, "` to frontend/config/chains.ts");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
