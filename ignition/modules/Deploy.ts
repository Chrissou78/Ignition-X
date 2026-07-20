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

  // LaunchFactory's constructor takes a 7th arg (stakingPoolFactory) since the
  // V4 update wired per-launch StakingPool deployment through it — deploy it
  // first so its address exists to pass in.
  const stakingPoolFactory = m.contract("StakingPoolFactory", []);

  const launchFactory = m.contract("LaunchFactory", [
    uniswapFactory,
    positionManager,
    weth,
    admin,
    platformRecipient,
    swapRouter,
    stakingPoolFactory,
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

  return { launchFactory, stakingPoolFactory, disperseFee, platformFeeRouterV2, liquidityFeeRouter };
});
