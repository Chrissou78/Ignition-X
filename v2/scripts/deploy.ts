// Deploys Ignition X V2 to the network given by --network. Run from v2/:
//
//   fork rehearsal:  V2_OWNER_SAFE=0x... npx hardhat run --build-profile production scripts/deploy.ts --network rhfork
//   mainnet:         see README-deploy.md (needs CONFIRM_MAINNET=yes and --build-profile production)
//
// The work is in lib/deploy.ts; this file only connects and passes the environment through. Every
// refusal (live network without CONFIRM_MAINNET=yes, no or invalid V2_OWNER_SAFE, a Safe without code on
// a live chain, a chain without a config entry, an existing live record) happens before any transaction.

import hre, { network } from "hardhat";
import { runDeploy } from "./lib/deploy.js";

const conn = await network.getOrCreate();
try {
  await runDeploy(conn, {
    networkName: conn.networkName,
    buildProfile: hre.globalOptions.buildProfile ?? "default",
    root: hre.config.paths.root,
    env: { V2_OWNER_SAFE: process.env.V2_OWNER_SAFE, CONFIRM_MAINNET: process.env.CONFIRM_MAINNET, V2_OWNER_IS_EOA: process.env.V2_OWNER_IS_EOA },
  });
} catch (e: any) {
  // A refusal is an expected outcome, not a crash: print it plainly and exit non-zero. A refusal happens
  // before any transaction and writes no record. A failure once transactions have started leaves
  // scripts/deployed.<network>.json as it was last rewritten: its `status` names the last confirmed step,
  // `contracts` the confirmed addresses, and `pendingTx` the transaction it was waiting for, if any.
  // README-deploy.md says what to do for each status.
  console.error(`
DEPLOYMENT STOPPED: ${e?.message ?? e}`);
  process.exitCode = 1;
}
