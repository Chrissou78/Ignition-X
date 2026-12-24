// Read-only check of a V2 deployment, run by the operator after the deploy and again after the Safe has
// accepted ownership. It reads scripts/deployed.<network>.json and compares the chain with it and with
// scripts/chains.ts; it never sends a transaction. Run from v2/ with the build profile the deploy used:
//
//   npx hardhat run --build-profile production scripts/check.ts --network robinhood
//
// Set EXPECT_OWNERSHIP=pending or EXPECT_OWNERSHIP=accepted to require one state; without it the check
// accepts either, as long as the hook, escrow and factory agree.

import { readFileSync } from "node:fs";
import hre, { network } from "hardhat";
import { chainConfig } from "./chains.js";
import { checkDeployment, printResults, type Ownership } from "./lib/check.js";
import { recordPath, type DeploymentRecord } from "./lib/deploy.js";

const conn: any = await network.getOrCreate();
const file = recordPath(hre.config.paths.root, conn.networkName);
const record: DeploymentRecord = JSON.parse(readFileSync(file, "utf8"));
const chainId: bigint = (await conn.ethers.provider.getNetwork()).chainId;
if (BigInt(record.chainId) !== chainId) throw new Error(`${file} is for chain ${record.chainId}, connected to ${chainId}`);
// A partial record lists only some contracts; checking it would only report what is missing. The
// runbook's "if the deployment stopped" table says how to finish or abandon such a deployment.
if (record.status.startsWith("partial:")) {
  throw new Error(`${file} is a partial deployment (${record.status}); see "If the deployment stopped" in README-deploy.md`);
}
const expectState = process.env.EXPECT_OWNERSHIP as Ownership | undefined;
if (expectState !== undefined && expectState !== "pending" && expectState !== "accepted") {
  throw new Error("EXPECT_OWNERSHIP must be pending or accepted");
}

console.log(`Checking ${file} against ${conn.networkName} (chain ${chainId})`);
const { results, ok, ownership } = await checkDeployment(conn.ethers, record, chainConfig(chainId), expectState);
printResults(results);
console.log(ok ? `\nAll ${results.length} checks passed; ownership ${ownership}.` : `\n${results.filter((r) => !r.ok).length} check(s) FAILED.`);
if (!ok) process.exitCode = 1;
