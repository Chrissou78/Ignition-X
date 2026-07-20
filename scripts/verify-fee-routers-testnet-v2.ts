// scripts/verify-fee-routers-testnet-v2.ts
import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const disperseFee = await ethers.getContractAt("DisperseFee", "0xC29008F1c8978a1aABC2FD4B056800656EeEe18d");
  const launchFactory = await ethers.getContractAt("LaunchFactory", "0x687CD5c8f4B60C2b85Ac7B663DFFAA5E4adbEB6b");
  const liquidityFeeRouter = await ethers.getContractAt("LiquidityFeeRouter", "0xaA83828D9f198fbBF367CEc21Fc930168f5Eb410");
  const platformFeeRouterV2 = await ethers.getContractAt("PlatformFeeRouterV2", "0x57675D23EDB032DfE04cf5C1D459857bf5647f3e");

  console.log("--- DisperseFee ---");
  console.log("owner:", await disperseFee.owner());
  console.log("feeRecipient:", await disperseFee.feeRecipient());
  console.log("flatFee:", await disperseFee.flatFee());
  console.log("transferGasLimit:", await disperseFee.transferGasLimit());
  console.log("accruedFee:", await disperseFee.accruedFee());

  console.log("--- LaunchFactory ---");
  console.log("owner:", await launchFactory.owner());
  const feeLockerAddress = await launchFactory.feeLocker();
  console.log("feeLocker (NEW address):", feeLockerAddress);

  console.log("--- LiquidityFeeRouter ---");
  console.log("owner:", await liquidityFeeRouter.owner());
  console.log("feeRecipient:", await liquidityFeeRouter.feeRecipient());
  console.log("liquidityFeeBps:", await liquidityFeeRouter.liquidityFeeBps());
  console.log("accruedFees(weth):", await liquidityFeeRouter.accruedFees(await liquidityFeeRouter.weth()));

  console.log("--- PlatformFeeRouterV2 ---");
  console.log("owner:", await platformFeeRouterV2.owner());
  console.log("feeRecipient:", await platformFeeRouterV2.feeRecipient());
  console.log("swapFeeBps:", await platformFeeRouterV2.swapFeeBps());
  console.log("accruedFees(weth):", await platformFeeRouterV2.accruedFees(await platformFeeRouterV2.weth()));

  const feeLocker = await ethers.getContractAt("FeeLocker", feeLockerAddress);
  console.log("--- FeeLocker (new instance) ---");
  console.log("owner:", await feeLocker.owner());
}

main().catch((err) => { console.error(err); process.exit(1); });
