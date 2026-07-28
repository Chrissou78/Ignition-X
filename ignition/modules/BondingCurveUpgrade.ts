import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Surgical follow-up: only LaunchFactory.sol changed (bonding-curve tick
// bounds are now owner-adjustable via setBondingCurveTicks, with a
// recalibrated default so 80% of supply sold lines up with the 4.2 ETH
// graduation threshold). StakingPoolFactory is untouched and stateless, so
// the existing deployed instance is reused rather than redeployed.
export default buildModule("BondingCurveUpgrade", (m) => {
  const uniswapFactory = m.getParameter("uniswapFactory");
  const positionManager = m.getParameter("positionManager");
  const weth = m.getParameter("weth");
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");
  const swapRouter = m.getParameter("swapRouter");
  const stakingPoolFactory = m.getParameter("stakingPoolFactory");

  const launchFactory = m.contract("LaunchFactory", [
    uniswapFactory,
    positionManager,
    weth,
    admin,
    platformRecipient,
    swapRouter,
    stakingPoolFactory,
  ]);

  return { launchFactory };
});
