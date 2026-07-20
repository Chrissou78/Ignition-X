// scripts/verify-fee-routers-mainnet-v2.ts
import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const disperseFee = await ethers.getContractAt("DisperseFee", "0xcEfc3Bc6950A67B8Ab8ecD20EB9d93f84B8EaB56");
  const launchFactory = await ethers.getContractAt("LaunchFactory", "0xb735Cc26f0DC03373cE0d5518752f75964F783a7");
  const liquidityFeeRouter = await ethers.getContractAt("LiquidityFeeRouter", "0x367677ABe0c895A772A2Ab0D2e97AFBae84A319a");
  const platformFeeRouterV2 = await ethers.getContractAt("PlatformFeeRouterV2", "0x82ba2c1083E748f3A9b280A57D5047Ac57a468a9");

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
