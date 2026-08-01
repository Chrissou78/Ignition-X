// One-off manual re-run of verifyNewLaunch for a specific already-launched
// token — for when the automatic post-launch verification failed (e.g. the
// missing @solidstate/hardhat-contract-sizer dependency that broke every
// verification until `npm install` was re-run at the repo root) and needs
// retriggering by hand instead of waiting for the next fresh launch.
// Usage: npx tsx src/verifyOneLaunch.ts <chainSlug> <tokenAddress> <positionId> <poolAddress> <name> <symbol>
import "dotenv/config";
import { chains } from "./config/chains.js";
import { verifyNewLaunch } from "./verifyContracts.js";

async function main() {
  const [chainSlug, tokenAddress, positionId, poolAddress, name, symbol] = process.argv.slice(2);
  if (!chainSlug || !tokenAddress || !positionId || !poolAddress || !name || !symbol) {
    console.error("Usage: npx tsx src/verifyOneLaunch.ts <chainSlug> <tokenAddress> <positionId> <poolAddress> <name> <symbol>");
    process.exit(1);
  }

  const cfg = chains.find((c) => c.slug === chainSlug);
  if (!cfg) {
    console.error(`Unknown chain slug: ${chainSlug}`);
    process.exit(1);
  }

  await verifyNewLaunch(cfg, { tokenAddress, positionId, poolAddress, name, symbol });
  console.log("Done.");
}

main();
