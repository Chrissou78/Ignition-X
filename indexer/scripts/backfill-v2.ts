// Ignition X V2 history: every V2 launch, whitelist, swap (with candles and graduation), staking reward,
// burn, stake, takeover and launched-token Transfer from the chain's V2 start block up to the indexer's
// current cursor. Run it once when V2 is first enabled (the live indexer only ever indexes forward from
// the cursor, which is already past the V2 start block), and to heal a range the live indexer gave up on
// (it logs the exact command and records the range in indexer_skipped_ranges; a clean --apply over a
// range marks the skipped ranges inside it healed). Safe to re-run: every write is idempotent on (tx_hash, log_index) or the
// row's natural key, so it can overlap the live indexer freely.
//
//   cd indexer && V2_ENABLED=true npx tsx scripts/backfill-v2.ts           # dry run: counts what it would write
//   cd indexer && V2_ENABLED=true npx tsx scripts/backfill-v2.ts --apply   # writes
//   cd indexer && npx tsx scripts/backfill-v2.ts --help
//
// NEEDS AN RPC WITH HISTORICAL STATE (an archive node) for any range older than the node's pruning window:
// swaps of USDG/cbBTC-paired launches are valued with reads AT THE SWAP'S BLOCK (the factory's pairConfig,
// the reference pool's slot0, liquidity and observe; see src/v2/pricing.ts). Point RPC_URL_<CHAIN> (see
// src/config/chains.ts) at an archive endpoint. The script checks this before it starts and stops with a
// clear message if a historical read is refused.
//
// The dry run reads the launches the database already has (so it knows their ids) and writes nothing; its
// counts are what it would hand the database, rows that already exist included.
// Window size and pacing follow lib/scanTuning.ts (RPC_URL_<CHAIN>, BACKFILL_BLOCK_RANGE,
// BACKFILL_DELAY_MS, BACKFILL_FROM_BLOCK, BACKFILL_LAST_BLOCKS, BACKFILL_TO_BLOCK).
// Run AFTER applying migrations/2026-10-09-v2-launches.sql.
import "dotenv/config";
import { createPublicClient, http } from "viem";
import { chains } from "../src/config/chains.js";
import { scanBounds, scanTuning } from "../src/lib/scanTuning.js";
import { isV2Enabled, V2_CHAINS, v2Abis } from "../src/v2/config.js";
import { backfillV2, type V2Client } from "../src/v2/ingest.js";
import { isPrunedStateError } from "../src/v2/pricing.js";
import { memoryV2Store, supabaseV2Store } from "../src/v2/store.js";
import { healSkippedRanges } from "../src/v2/skipped.js";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: V2_ENABLED=true npx tsx scripts/backfill-v2.ts [--apply]

Indexes Ignition X V2 history from the V2 start block to the indexer's cursor. Dry run unless --apply.

Requires an RPC with historical state (an archive node): non-ETH pairs are valued with reads at each
swap's block (pairConfig, slot0, liquidity, observe). Set RPC_URL_<CHAIN> to an archive endpoint.
Range and pacing: BACKFILL_FROM_BLOCK, BACKFILL_TO_BLOCK, BACKFILL_LAST_BLOCKS, BACKFILL_BLOCK_RANGE, BACKFILL_DELAY_MS.`);
  process.exit(0);
}

const ARCHIVE_HINT =
  "this RPC no longer has the state of old blocks (it is not an archive node). V2 swaps are valued with " +
  "reads at their own block, so the backfill needs historical state: set RPC_URL_<CHAIN> to an archive endpoint and run it again.";

// Imported only now so --help works without database credentials (the client is created on import).
const { supabase } = await import("../src/lib/supabase.js");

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

  const publicClient = createPublicClient({ transport: http(cfg.rpcUrl) });
  // Fail before writing anything if the endpoint cannot read state at the oldest block of the range.
  try {
    await publicClient.readContract({ address: v2.factory, abi: v2Abis.factory, functionName: "TOTAL_SUPPLY", blockNumber: bounds.from });
  } catch (err) {
    if (isPrunedStateError(err)) {
      console.error(`[${cfg.slug}] cannot read block ${bounds.from}: ${ARCHIVE_HINT}`);
      process.exit(1);
    }
    throw err;
  }

  const client = publicClient as unknown as V2Client;
  const live = supabaseV2Store(supabase);
  const store = apply ? live : memoryV2Store(await live.loadLaunches(chainRow.id));
  const tuning = scanTuning(cfg.slug);
  console.log(`[${cfg.slug}] ${bounds.from} -> ${bounds.to} (${bounds.to - bounds.from + 1n} blocks, ${bounds.note}) via ${tuning.label}`);

  let total;
  try {
    total = await backfillV2({ client, store, chain: v2, chainDbId: chainRow.id }, bounds.from, bounds.to, tuning, (at, window) =>
      console.log(`  [${cfg.slug}] through block ${at} (window ${window})`),
    );
  } catch (err) {
    if (isPrunedStateError(err)) {
      console.error(`[${cfg.slug}] a historical read failed: ${ARCHIVE_HINT}`, err);
      process.exit(1);
    }
    throw err;
  }

  console.log(
    `[${cfg.slug}] ${apply ? "written" : "would write"}: ${total.launches} launches, ${total.whitelist} whitelist rows, ` +
      `${total.swaps} swaps (${total.unpriced} without an ETH price), ${total.candles} candle updates, ${total.graduation} graduation updates, ` +
      `${total.stakingRewards} staking reward rows, ${total.burns} burns, ${total.stakeDeltas} stake changes, ` +
      `${total.transfers} token transfers, ${total.cto} takeovers`,
  );

  // Ranges the live indexer gave up on (indexer_skipped_ranges) that this run covered are now healed, but
  // only after a clean --apply: a write the store logged and carried on past leaves them open.
  if (apply) {
    const errors = live.writeErrors();
    if (errors > 0) {
      console.warn(`[${cfg.slug}] ${errors} write(s) failed (logged above); skipped ranges in ${bounds.from}–${bounds.to} are left unhealed. Fix and run again.`);
    } else {
      // Blocks before the V2 start block hold nothing V2, so a skipped range that begins before it (the
      // live indexer covers V1 ranges that straddle the start) is covered once its V2 part is.
      const healFrom = bounds.from <= v2.startBlock ? 0n : bounds.from;
      const healed = await healSkippedRanges(supabase, chainRow.id, healFrom, bounds.to);
      if (healed !== null) console.log(`[${cfg.slug}] marked ${healed} skipped range(s) inside ${bounds.from}–${bounds.to} as healed.`);
    }
  }
}
if (ran === 0) console.log("V2 is not enabled for any configured chain (set V2_ENABLED=true); nothing to do.");
