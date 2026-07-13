// scripts/inspect-position.js
import hre from "hardhat";

const POOL_ABI = [
  "function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function token0() external view returns (address)",
  "function token1() external view returns (address)",
];

async function main() {
  const { ethers } = await hre.network.connect();

  // --- Update these for whichever launch you're inspecting ---
  const LAUNCH_FACTORY = "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd";
  const POOL = "0x711688e263Ba051CB16C3B07c4305f3dF19B05dE";
  const NFT_TOKEN_ID = 1;
  const POSITION_ID = 0;
  const PROJECT_TOKEN = "0x0F58BaB1dE694DdBfE49D79cB524cbAC1D58D9d1";
  // -------------------------------------------------------------

  const launchFactory = await ethers.getContractAt("LaunchFactory", LAUNCH_FACTORY);
  const feeLockerAddress = await launchFactory.feeLocker();
  const feeLocker = await ethers.getContractAt("FeeLocker", feeLockerAddress);
  const positionManagerAddress = await launchFactory.positionManager();
  const positionManager = await ethers.getContractAt(
    "INonfungiblePositionManager",
    positionManagerAddress
  );

  const [signer] = await ethers.getSigners();
  const pool = new ethers.Contract(POOL, POOL_ABI, signer);

  console.log("\n=== Pool state (slot0) ===");
  const slot0 = await pool.slot0();
  const token0 = await pool.token0();
  const token1 = await pool.token1();
  console.log("token0:", token0);
  console.log("token1:", token1);
  console.log("projectToken is token0:", token0.toLowerCase() === PROJECT_TOKEN.toLowerCase());
  console.log("sqrtPriceX96:", slot0.sqrtPriceX96.toString());
  console.log("current tick:", slot0.tick.toString());
  console.log("unlocked:", slot0.unlocked);

  console.log("\n=== NFT position (NonfungiblePositionManager) ===");
  const pos = await positionManager.positions(NFT_TOKEN_ID);
  console.log("token0:", pos.token0);
  console.log("token1:", pos.token1);
  console.log("fee:", pos.fee.toString());
  console.log("tickLower:", pos.tickLower.toString());
  console.log("tickUpper:", pos.tickUpper.toString());
  console.log("liquidity:", pos.liquidity.toString());
  console.log("tokensOwed0:", pos.tokensOwed0.toString());
  console.log("tokensOwed1:", pos.tokensOwed1.toString());

  const inRange = slot0.tick >= pos.tickLower && slot0.tick <= pos.tickUpper;
  console.log("current tick inside position range:", inRange, "(expected: false for single-sided liquidity)");

  console.log("\n=== FeeLocker registered position ===");
  const lockerPos = await feeLocker.positions(POSITION_ID);
  console.log("tokenId:", lockerPos.tokenId.toString());
  console.log("projectToken:", lockerPos.projectToken);
  console.log("weth:", lockerPos.weth);
  console.log("creatorOwner:", lockerPos.creatorOwner);
  console.log("creatorRecipient:", lockerPos.creatorRecipient);
  console.log("recipientRenounced:", lockerPos.recipientRenounced);
  console.log("exists:", lockerPos.exists);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
