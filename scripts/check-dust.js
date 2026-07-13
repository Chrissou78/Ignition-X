// scripts/check-dust.js
import hre from "hardhat";

async function main() {
  const { ethers } = await hre.network.connect();

  const LAUNCH_FACTORY = "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd";
  const PROJECT_TOKEN = "0x0F58BaB1dE694DdBfE49D79cB524cbAC1D58D9d1";

  const token = await ethers.getContractAt("LaunchToken", PROJECT_TOKEN);
  const totalSupply = await token.totalSupply();
  const factoryBalance = await token.balanceOf(LAUNCH_FACTORY);

  console.log("Total supply:", totalSupply.toString());
  console.log("LaunchFactory leftover balance:", factoryBalance.toString());
  console.log(
    "Percent stuck as dust:",
    ((Number(factoryBalance) / Number(totalSupply)) * 100).toFixed(6) + "%"
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
