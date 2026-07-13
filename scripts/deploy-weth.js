import { network } from "hardhat";

const { ethers, networkName } = await network.connect();

console.log(`Deploying WETH9 to ${networkName}...`);

const weth = await ethers.deployContract("WETH9");

console.log("Waiting for the deployment tx to confirm...");
await weth.waitForDeployment();

const wethAddress = await weth.getAddress();
console.log("WETH9 deployed at:", wethAddress);
