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
//
// CATCH-UP ROUNDS. The range ends at the cursor read when the run starts, but the live indexer keeps going
// meanwhile and, until this run has written a launch, skips that launch's swaps, transfers and stakes in its
// blocks (it only knows launches already in the database). So when the range is done the script re-reads the
// cursor and backfills the blocks the live indexer did meanwhile, BACKFILL_CATCHUP_ROUNDS times (default 3,
// at most 20), waiting BACKFILL_SETTLE_MS (default 15000) before each read so a live pass in flight can
// checkpoint (see backfillV2UntilCaughtUp in src/v2/ingest.ts). Each extension is printed. With an explicit
// BACKFILL_TO_BLOCK (healing a given range) there are no rounds: the operator chose the end.
// Run AFTER applying migrations/2026-10-09-v2-launches.sql.
import "dotenv/config";
import { createPublicClient } from "viem";
import { rpcTransport } from "../src/lib/rpcTransport.js";
import { chains } from "../src/config/chains.js";
import { scanBounds, scanTuning } from "../src/lib/scanTuning.js";
import { isV2Enabled, V2_CHAINS, v2Abis } from "../src/v2/config.js";
import { BACKFILL_CATCHUP_ROUNDS, BACKFILL_SETTLE_MS, backfillV2UntilCaughtUp, type V2Client } from "../src/v2/ingest.js";
import { isPrunedStateError } from "../src/v2/pricing.js";
import { memoryV2Store, supabaseV2Store } from "../src/v2/store.js";
import { healSkippedRanges } from "../src/v2/skipped.js";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: V2_ENABLED=true npx tsx scripts/backfill-v2.ts [--apply]

Indexes Ignition X V2 history from the V2 start block to the indexer's cursor. Dry run unless --apply.

Requires an RPC with historical state (an archive node): non-ETH pairs are valued with reads at each
swap's block (pairConfig, slot0, liquidity, observe). Set RPC_URL_<CHAIN> to an archive endpoint.
Range and pacing: BACKFILL_FROM_BLOCK, BACKFILL_TO_BLOCK, BACKFILL_LAST_BLOCKS, BACKFILL_BLOCK_RANGE, BACKFILL_DELAY_MS.

After its range it re-reads the indexer's cursor and backfills what the live indexer did meanwhile
(BACKFILL_CATCHUP_ROUNDS rounds, default ${BACKFILL_CATCHUP_ROUNDS}; BACKFILL_SETTLE_MS before each, default ${BACKFILL_SETTLE_MS}).
No rounds when BACKFILL_TO_BLOCK is set.`);
  process.exit(0);
}

const ARCHIVE_HINT =
  "this RPC no longer has the state of old blocks (it is not an archive node). V2 swaps are valued with " +
  "reads at their own block, so the backfill needs historical state: set RPC_URL_<CHAIN> to an archive endpoint and run it again.";

// Imported only now so --help works without database credentials (the client is created on import).
const { supabase } = await import("../src/lib/supabase.js");

const apply = process.argv.includes("--apply");
const envInt = (name: string, fallback: number): number => {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number >= 0, got "${raw}"`);
  return n;
};
// An explicit end means the operator is backfilling a chosen range (a skipped range to heal): no rounds.
const explicitTo = !!process.env.BACKFILL_TO_BLOCK?.trim();
const catchUpRounds = explicitTo ? 0 : envInt("BACKFILL_CATCHUP_ROUNDS", BACKFILL_CATCHUP_ROUNDS);
const settleMs = envInt("BACKFILL_SETTLE_MS", BACKFILL_SETTLE_MS);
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

  // The same limited transport as the live indexer, with its Etherscan fallback when ETHERSCAN_API_KEY is set.
  const publicClient = createPublicClient({ transport: rpcTransport(cfg.rpcUrl, cfg.chainId) });
  // Fail before writing anything if the endpoint cannot read state at the oldest block of the range.
  // BACKFILL_SKIP_ARCHIVE_CHECK=1 skips this for a range whose launches are all ETH-paired (valued without
  // historical reads) on a pruned RPC; a historical read the run does need still stops it below.
  try {
    if (process.env.BACKFILL_SKIP_ARCHIVE_CHECK !== "1") {
      await publicClient.readContract({ address: v2.factory, abi: v2Abis.factory, functionName: "TOTAL_SUPPLY", blockNumber: bounds.from });
    }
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

  const readCursor = async (): Promise<bigint> => {
    const { data, error } = await supabase.from("chains").select("last_indexed_block").eq("id", chainRow.id).single();
    if (error) throw error;
    return BigInt(data.last_indexed_block);
  };

  let total;
  let coveredTo = bounds.to;
  try {
    const run = await backfillV2UntilCaughtUp({ client, store, chain: v2, chainDbId: chainRow.id }, bounds.from, bounds.to, tuning, {
      readCursor,
      rounds: catchUpRounds,
      settleMs,
      onProgress: (at, window) => console.log(`  [${cfg.slug}] through block ${at} (window ${window})`),
      onRound: (round, cursor, covered) =>
        console.log(
          `[${cfg.slug}] catch-up round ${round}/${catchUpRounds}: the indexer's cursor is at ${cursor}, this run has covered through ${covered}` +
            (cursor <= covered ? "; nothing new." : "."),
        ),
      onExtend: (round, from, to) =>
        console.log(`[${cfg.slug}] catch-up round ${round}: extending to ${from} -> ${to} (${to - from + 1n} blocks the live indexer did meanwhile)`),
    });
    total = run.total;
    coveredTo = run.coveredTo;
  } catch (err) {
    if (isPrunedStateError(err)) {
      console.error(`[${cfg.slug}] a historical read failed: ${ARCHIVE_HINT}`, err);
      process.exit(1);
    }
    throw err;
  }

  console.log(`[${cfg.slug}] covered ${bounds.from} -> ${coveredTo}${coveredTo > bounds.to ? ` (the range ${bounds.from} -> ${bounds.to} plus catch-up rounds)` : ""}.`);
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
      console.warn(`[${cfg.slug}] ${errors} write(s) failed (logged above); skipped ranges in ${bounds.from}–${coveredTo} are left unhealed. Fix and run again.`);
    } else {
      // Blocks before the V2 start block hold nothing V2, so a skipped range that begins before it (the
      // live indexer covers V1 ranges that straddle the start) is covered once its V2 part is.
      const healFrom = bounds.from <= v2.startBlock ? 0n : bounds.from;
      const healed = await healSkippedRanges(supabase, chainRow.id, healFrom, coveredTo);
      if (healed !== null) console.log(`[${cfg.slug}] marked ${healed} skipped range(s) inside ${bounds.from}–${coveredTo} as healed.`);
      // The verification pass of the runbook (docs/ignition-x-migration.md, V.4): from where this run ended to
      // the cursor at that time, which covers any live pass that was still in flight when the last round read it.
      if (!explicitTo) console.log(`[${cfg.slug}] verification pass: BACKFILL_FROM_BLOCK=${coveredTo} npm run backfill:v2 -- --apply`);
    }
  }
}
if (ran === 0) console.log("V2 is not enabled for any configured chain (set V2_ENABLED=true); nothing to do.");
