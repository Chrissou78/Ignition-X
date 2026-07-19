import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("HoodXchangeDeploy", (m) => {
  const uniswapFactory = m.getParameter("uniswapFactory");
  const positionManager = m.getParameter("positionManager");
  const weth = m.getParameter("weth");
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");
  const swapRouter = m.getParameter("swapRouter");

  const disperseFeeRecipient = m.getParameter("disperseFeeRecipient");
  const disperseFlatFee = m.getParameter("disperseFlatFee");
  const disperseTransferGasLimit = m.getParameter("disperseTransferGasLimit");

  const launchFactory = m.contract("LaunchFactory", [
    uniswapFactory,
    positionManager,
    weth,
    admin,
    platformRecipient,
    swapRouter,
  ]);

  const disperseFee = m.contract("DisperseFee", [
    disperseFeeRecipient,
    disperseFlatFee,
    disperseTransferGasLimit,
    admin,
  ]);

  const platformFeeRouterV2 = m.contract("PlatformFeeRouterV2", [
    swapRouter,
    weth,
    platformRecipient,
    admin,
  ]);

  const liquidityFeeRouter = m.contract("LiquidityFeeRouter", [
    positionManager,
    weth,
    platformRecipient,
    admin,
  ]);

  return { launchFactory, disperseFee, platformFeeRouterV2, liquidityFeeRouter };
});
