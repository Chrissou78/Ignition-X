// Deploys TokenLockerV2 from the deployer, starts the ownership handover to the Safe (Ownable2Step:
// the Safe must then call acceptOwnership), checks the result and writes the record.
//
//   npx hardhat run --build-profile production scripts/deployLocker.ts --network robinhood   (CONFIRM_MAINNET=yes)
import hre, { network } from "hardhat";
import { writeFileSync } from "node:fs";
import { checkLocker, constructorArgs, lockerArgs, type LockerRecord } from "./lib/locker.js";

const conn = await network.getOrCreate();
const { ethers } = conn;
try {
  const live = conn.networkName === "robinhood";
  if (live && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing a live network without CONFIRM_MAINNET=yes");
  const buildProfile = hre.globalOptions.buildProfile ?? "default";
  if (live && buildProfile !== "production") throw new Error("deploy with --build-profile production (verification matches only that build)");
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const args = lockerArgs(chainId);
  const [deployer] = await ethers.getSigners();
  for (const [name, addr] of Object.entries(args)) {
    if ((await ethers.provider.getCode(addr)) === "0x" && name !== "feeRecipient") throw new Error(`${name} ${addr} has no code on chain ${chainId}`);
  }
  console.log(`deployer ${deployer.address}, balance ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} ETH`);
  const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
  const deployTx = locker.deploymentTransaction()!;
  const receipt = await deployTx.wait();
  const address = await locker.getAddress();
  console.log(`TokenLockerV2 ${address} (tx ${deployTx.hash}, block ${receipt!.blockNumber})`);
  const handover = await locker.transferOwnership(args.ownerSafe);
  await handover.wait();
  console.log(`ownership offered to the Safe ${args.ownerSafe} (tx ${handover.hash}); the Safe must call acceptOwnership()`);

  const record: LockerRecord = {
    chainId,
    address,
    deployer: deployer.address,
    ownerSafe: args.ownerSafe,
    args,
    block: receipt!.blockNumber,
    txHash: deployTx.hash,
    writtenAt: new Date().toISOString(),
    buildProfile,
  };
  const problems = await checkLocker(ethers, record);
  if (problems.length) throw new Error(`deployed but the checks failed:\n- ${problems.join("\n- ")}`);
  const path = `${hre.config.paths.root}/scripts/deployed-locker.${conn.networkName}.json`;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  console.log(`record ${path}`);
  console.log(
    `verify: npx hardhat verify etherscan --build-profile production --network ${conn.networkName} ${address} ${constructorArgs(deployer.address, args).join(" ")}`,
  );
} catch (e: any) {
  console.error(`\nDEPLOYMENT STOPPED: ${e?.message ?? e}`);
  process.exitCode = 1;
}
