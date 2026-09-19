import "dotenv/config";
import { serviceClient } from "../db/client.js";
import { supabaseRepositories } from "../db/repositories.js";
import { subscribe } from "../price/pyth.js";
import { runTick } from "./tick.js";

const FEEDS = new Map<string, string>(
  (process.env.PERP_FEEDS ?? "")
    .split(",")
    .filter(Boolean)
    .map((pair) => {
      const [market, feed] = pair.split(":");
      if (!market || !feed) throw new Error(`PERP_FEEDS entry "${pair}" must be MARKET:FEED_ID`);
      return [market, feed] as [string, string];
    }),
);

async function main(): Promise<void> {
  if (FEEDS.size === 0) throw new Error("PERP_FEEDS is empty — nothing to price");

  const repos = supabaseRepositories(serviceClient());
  const inFlight = new Set<string>();

  const stop = await subscribe(FEEDS, (update) => {
    // One tick per market at a time. Pyth pushes faster than a tick completes,
    // and two concurrent ticks on one market would liquidate the same position
    // twice against two different marks.
    if (inFlight.has(update.marketId)) return;
    inFlight.add(update.marketId);

    runTick(update, repos, new Date())
      .catch((err) => console.error(`[tick] ${update.marketId}:`, err))
      .finally(() => inFlight.delete(update.marketId));
  });

  process.on("SIGINT", () => { stop(); process.exit(0); });
  process.on("SIGTERM", () => { stop(); process.exit(0); });

  console.log(`[engine] running on ${FEEDS.size} market(s)`);
}

main().catch((err) => { console.error(err); process.exit(1); });
