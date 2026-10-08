// Ignition X V2 history: every V2 launch, whitelist, swap (with candles and graduation), staking reward,
// burn, stake, takeover and launched-token Transfer from the chain's V2 start block up to the indexer's
// current cursor. Run it once when V2 is first enabled: the live indexer only ever indexes forward from
// the cursor, which is already past the V2 start block. Safe to re-run — every write is idempotent on
// (tx_hash, log_index) or the row's natural key, so it can overlap the live indexer freely.
//
//   cd indexer && V2_ENABLED=true npx tsx scripts/backfill-v2.ts           # dry run: counts what it would write
//   cd indexer && V2_ENABLED=true npx tsx scripts/backfill-v2.ts --apply   # writes
//
// The dry run reads the launches the database already has (so it knows their ids) and writes nothing.
// Window size and pacing follow lib/scanTuning.ts (RPC_URL_<CHAIN>, BACKFILL_BLOCK_RANGE,
// BACKFILL_DELAY_MS, BACKFILL_FROM_BLOCK, BACKFILL_LAST_BLOCKS, BACKFILL_TO_BLOCK).
// Run AFTER applying migrations/2026-10-09-v2-launches.sql.
import "dotenv/config";
import { createPublicClient, http } from "viem";
import { chains } from "../src/config/chains.js";
import { supabase } from "../src/lib/supabase.js";
import { scanBounds, scanTuning } from "../src/lib/scanTuning.js";
import { isV2Enabled, V2_CHAINS } from "../src/v2/config.js";
import { backfillV2, type V2Client } from "../src/v2/ingest.js";
import { memoryV2Store, supabaseV2Store } from "../src/v2/store.js";

const apply = process.argv.includes("--apply");
console.log(apply ? "APPLY mode: writing V2 rows." : "Dry run: nothing is written. Pass --apply to write.");

let ran = 0;
for (const cfg of chains) {
  // The same gate as the live indexer: nothing V2 runs unless V2_ENABLED is exactly "true".
  if (!isV2Enabled(cfg.chainId)) continue;
  ran++;
  const v2 = V2_CHAINS[cfg.chainId];

  const { data: chainRow, error: chainError } = await supabase.from("chains").select("id, last_indexed_block").eq("slug", cfg.slug).maybeSingle();
  if (chainError) throw chainError;
  if (!chainRow) {
    console.warn(`[${cfg.slug}] no chains row, skipping.`);
    continue;
  }

  const cursor = BigInt(chainRow.last_indexed_block);
  const bounds = scanBounds(v2.startBlock, cursor);
  if (bounds.from > bounds.to) {
    console.log(`[${cfg.slug}] the cursor (${cursor}) is before the V2 start block (${v2.startBlock}); the live indexer will cover it.`);
    continue;
  }

  const client = createPublicClient({ transport: http(cfg.rpcUrl) }) as unknown as V2Client;
  const live = supabaseV2Store(supabase);
  const store = apply ? live : memoryV2Store(await live.loadLaunches(chainRow.id));
  const tuning = scanTuning(cfg.slug);
  console.log(`[${cfg.slug}] ${bounds.from} -> ${bounds.to} (${bounds.to - bounds.from + 1n} blocks, ${bounds.note}) via ${tuning.label}`);

  const total = await backfillV2({ client, store, chain: v2, chainDbId: chainRow.id }, bounds.from, bounds.to, tuning, (at, window) =>
    console.log(`  [${cfg.slug}] through block ${at} (window ${window})`),
  );

  console.log(
    `[${cfg.slug}] ${apply ? "written" : "would write"}: ${total.launches} launches, ${total.whitelist} whitelist rows, ` +
      `${total.swaps} swaps, ${total.candles} candle updates, ${total.graduation} graduation updates, ` +
      `${total.stakingRewards} staking reward rows, ${total.burns} burns, ${total.stakeDeltas} stake changes, ` +
      `${total.transfers} token transfers, ${total.cto} takeovers`,
  );
}
if (ran === 0) console.log("V2 is not enabled for any configured chain (set V2_ENABLED=true); nothing to do.");
