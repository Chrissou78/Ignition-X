// Deploys TokenLockerV2 from the deployer, starts the ownership handover to the Safe (Ownable2Step:
// the Safe must then call acceptOwnership), checks the result and writes the record.
//
//   npx hardhat run --build-profile production scripts/deployLocker.ts --network robinhood   (CONFIRM_MAINNET=yes)
//
// The record scripts/deployed-locker.<network>.json is written the moment the contract exists and rewritten
// after each later step, so a failure never loses the address. Its `status` says how far the run got:
// "deployed" -> "ownership-offered" -> "verified" (or "checks-failed", with `problems`). README-deploy.md says
// what to do for each. A live network that already has a record is refused (move the record aside to redeploy).
import hre, { network } from "hardhat";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  checkLockerWithRetry,
  constructorArgs,
  lockerArgs,
  lockerRecordPath,
  lockerRecordsForChain,
  writeLockerRecord,
  type LockerRecord,
} from "./lib/locker.js";

const conn = await network.getOrCreate();
const { ethers } = conn;
const root = hre.config.paths.root;
const file = lockerRecordPath(root, conn.networkName);
let record: LockerRecord | undefined; // set once the contract is deployed
try {
  // Any real network (an http connection) is live, whatever it is called.
  const live = conn.networkConfig.type === "http";
  if (live && process.env.CONFIRM_MAINNET !== "yes") throw new Error(`refusing the live network "${conn.networkName}" without CONFIRM_MAINNET=yes`);
  const buildProfile = hre.globalOptions.buildProfile ?? "default";
  if (live && buildProfile !== "production") throw new Error("deploy with --build-profile production (verification matches only that build)");
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const args = lockerArgs(chainId);
  if (live) {
    // The record is the only durable note of the address; a second run must not bury it.
    const own = path.basename(file);
    const existing = lockerRecordsForChain(root, chainId);
    if (existsSync(file) && !existing.includes(own)) existing.push(own);
    if (existing.length > 0) {
      const addresses = existing.map((f) => {
        try {
          return `${f} (${JSON.parse(readFileSync(path.join(root, "scripts", f), "utf8")).address})`;
        } catch {
          return f;
        }
      });
      throw new Error(`a TokenLockerV2 deployment to chain ${chainId} is already recorded in ${addresses.join(", ")}; move it aside to deploy another`);
    }
  }
  const [deployer] = await ethers.getSigners();
  for (const [name, addr] of Object.entries(args)) {
    // The fee recipient may be any account, the fee is a number, and a chain without V1 passes the zero address.
    if (name === "feeRecipient" || name === "lockFee" || (name === "v1Factory" && BigInt(addr) === 0n)) continue;
    // The owner is normally a Safe; a plain wallet only when asked for by name (a chain safe.global lacks, Elysium).
    if (name === "ownerSafe" && process.env.V2_OWNER_IS_EOA === "yes") continue;
    if ((await ethers.provider.getCode(addr)) === "0x") throw new Error(`${name} ${addr} has no code on chain ${chainId}`);
  }
  console.log(`deployer ${deployer.address}, balance ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} ETH`);
  const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
  const deployTx = locker.deploymentTransaction()!;
  const receipt = await deployTx.wait();
  const address = await locker.getAddress();
  console.log(`TokenLockerV2 ${address} (tx ${deployTx.hash}, block ${receipt!.blockNumber})`);
  record = {
    chainId,
    address,
    deployer: deployer.address,
    ownerSafe: args.ownerSafe,
    args,
    block: receipt!.blockNumber,
    txHash: deployTx.hash,
    writtenAt: new Date().toISOString(),
    buildProfile,
    status: "deployed",
  };
  writeLockerRecord(file, record);
  console.log(`record ${file} (status deployed)`);

  const handover = await locker.transferOwnership(args.ownerSafe);
  await handover.wait();
  record = { ...record, status: "ownership-offered", ownershipTxHash: handover.hash, writtenAt: new Date().toISOString() };
  writeLockerRecord(file, record);
  console.log(`ownership offered to the Safe ${args.ownerSafe} (tx ${handover.hash}); the Safe must call acceptOwnership()`);

  const problems = await checkLockerWithRetry(ethers, record);
  if (problems.length) {
    record = { ...record, status: "checks-failed", problems, writtenAt: new Date().toISOString() };
    writeLockerRecord(file, record);
    throw new Error(`the checks failed:\n- ${problems.join("\n- ")}`);
  }
  record = { ...record, status: "verified", writtenAt: new Date().toISOString() };
  delete record.problems;
  writeLockerRecord(file, record);
  console.log(`record ${file} (status verified)`);
  console.log(
    `verify: npx hardhat verify etherscan --build-profile production --network ${conn.networkName} ${address} ${constructorArgs(deployer.address, args).join(" ")}`,
  );
} catch (e: any) {
  const msg = e?.message ?? String(e);
  const where = record
    ? `\nTokenLockerV2 IS DEPLOYED at ${record.address} (deploy tx ${record.txHash}, block ${record.block}); the record is ${file} (status ${record.status}). See "If the script stops after deploying" in README-deploy.md.`
    : "";
  console.error(`\nDEPLOYMENT STOPPED: ${msg}${where}`);
  process.exitCode = 1;
}
