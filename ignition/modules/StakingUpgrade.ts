import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Surgical follow-up to HoodXchangeDeploy: only StakingPool.sol changed (no-staker
// rewards now route to treasury instead of queuing for whoever stakes first), so
// only StakingPoolFactory (inlines StakingPool's creation bytecode) and
// LaunchFactory (holds stakingPoolFactory as an immutable) need fresh addresses.
// A full HoodXchangeDeploy#--reset would also churn DisperseFee/PlatformFeeRouterV2/
// LiquidityFeeRouter for no reason and strand whatever fees they've already accrued.
export default buildModule("StakingUpgrade", (m) => {
  const uniswapFactory = m.getParameter("uniswapFactory");
  const positionManager = m.getParameter("positionManager");
  const weth = m.getParameter("weth");
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");
  const swapRouter = m.getParameter("swapRouter");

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

  return { stakingPoolFactory, launchFactory };
});
