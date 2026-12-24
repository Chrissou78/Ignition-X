// One-time backfill for public.token_burns.
//
// Why this is needed: the live indexer's burn-insert code had a real bug —
// it included a `token_address` field that was never a column on this
// table, so PostgREST rejected every single upsert with "column
// token_burns.token_address does not exist", silently swallowed by the
// `if (error) console.error(...)` a few lines down. Confirmed live against
// a real transaction (FeeLocker -> address(0) burn for STAG, block
// 28313484) that never made it into the table despite the indexer's
// checkpoint having long since passed that block. Fixed in indexer.ts (the
// token_address field removed, and dead-address 0x...dEaD burns now also
// detected, not just address(0)) — this script re-scans full on-chain
// Transfer history per launch to fill in everything that was silently
// dropped before that fix, for both burn destinations.
//
// Re-scans on-chain logs directly (not the `swaps` table, which only ever
// captured pool Swap events, never plain ERC20 Transfers) since burns are
// just Transfer(from, <burn address>, amount) events with no separate
// record anywhere else. Safe to re-run: upserts on (tx_hash, log_index).
import "dotenv/config";
import { createPublicClient, http, getAddress, zeroAddress } from "viem";
import { chains } from "./config/chains.js";
import { requireV1Factory } from "./lib/v1Stack.js";
import { supabase } from "./lib/supabase.js";
import { erc20TransferEventAbi } from "./abis/events.js";

const MAX_BLOCK_RANGE = 5000n;
const DEAD_ADDRESS = getAddress("0x000000000000000000000000000000000000dEaD");

// The public Robinhood RPC 429s hard on a bulk historical scan — confirmed
// live twice: first a run that fully exhausted viem's own built-in retry
// (fixed by adding withRateLimitRetry below), then a second run that still
// spent most of its time retrying at only 400ms between chunks. A much
// bigger fixed gap between requests (proactive pacing) cuts down on how
// often the reactive 429 backoff below even needs to kick in, rather than
// relying on it alone.
const CHUNK_DELAY_MS = 1500;
const MAX_429_RETRIES = 8;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRateLimitRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const is429 = err?.code === 429 || err?.details === "Too Many Requests" || err?.cause?.code === 429;
      if (!is429 || attempt >= MAX_429_RETRIES) throw err;
      const backoffMs = 1000 * 2 ** attempt;
      console.warn(`  rate-limited, retrying in ${backoffMs}ms (attempt ${attempt + 1}/${MAX_429_RETRIES})`);
      await sleep(backoffMs);
    }
  }
}

async function backfillChain(cfg: (typeof chains)[number]) {
  const client = createPublicClient({ transport: http(cfg.rpcUrl) });

  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  const { data: launches } = await supabase
    .from("launches")
    .select("id, token_address, block_number")
    .eq("chain_id", chainRow.id)
    // V1 launches only. A V2 buy-back's Transfer(escrow -> 0) would be recorded
    // here as a spontaneous burn on top of the auto_claim row v2/ingest.ts
    // writes from BoughtBackAndBurned; V2 burns come from that path alone.
    .not("pool_address", "is", null);
  if (!launches || launches.length === 0) {
    console.log(`[${cfg.slug}] no launches yet, nothing to backfill`);
    return;
  }

  requireV1Factory(cfg);
  const feeLockerAddress = (await client.readContract({
    address: cfg.factoryAddress,
    abi: [
      { type: "function", name: "feeLocker", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" },
    ],
    functionName: "feeLocker",
  })) as `0x${string}`;

  const { data: feeLockerPositionRows } = await supabase
    .from("fee_locker_positions")
    .select("id, launch_id")
    .in("launch_id", launches.map((l) => l.id));
  const launchToFeeLockerPositionId = new Map((feeLockerPositionRows ?? []).map((r) => [r.launch_id, r.id]));

  const earliestLaunchBlock = launches.reduce(
    (min, l) => (BigInt(l.block_number) < min ? BigInt(l.block_number) : min),
    BigInt(launches[0].block_number)
  );
  const tokenToLaunchId = new Map(launches.map((l) => [getAddress(l.token_address), l.id]));
  const tokenAddresses = launches.map((l) => getAddress(l.token_address) as `0x${string}`);

  const latest = await client.getBlockNumber();
  const safeBlock = latest - BigInt(cfg.confirmations);

  let inserted = 0;
  let scanned = 0;
  for (let from = earliestLaunchBlock; from <= safeBlock; from += MAX_BLOCK_RANGE + 1n) {
    const to = from + MAX_BLOCK_RANGE < safeBlock ? from + MAX_BLOCK_RANGE : safeBlock;
    const logs = await withRateLimitRetry(() =>
      client.getLogs({ address: tokenAddresses, events: erc20TransferEventAbi, fromBlock: from, toBlock: to })
    );
    scanned += logs.length;
    await sleep(CHUNK_DELAY_MS);

    for (const log of logs) {
      if (log.eventName !== "Transfer") continue;
      const { from: fromAddr, to: toAddr, value } = log.args as any;
      if ((value as bigint) === 0n) continue;
      const toChecksum = getAddress(toAddr);
      if (toChecksum !== zeroAddress && toChecksum !== DEAD_ADDRESS) continue;

      const launchId = tokenToLaunchId.get(getAddress(log.address));
      if (!launchId) continue;

      const block = await withRateLimitRetry(() => client.getBlock({ blockNumber: log.blockNumber! }));
      const isAutoClaimBurn = getAddress(fromAddr) === feeLockerAddress;

      const { error } = await supabase.from("token_burns").upsert(
        {
          chain_id: chainRow.id,
          launch_id: launchId,
          burner: getAddress(fromAddr),
          amount: (value as bigint).toString(),
          tx_hash: log.transactionHash!,
          log_index: log.logIndex!,
          block_number: log.blockNumber!.toString(),
          timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          source: isAutoClaimBurn ? "auto_claim" : "spontaneous",
          fee_locker_position_id: isAutoClaimBurn ? launchToFeeLockerPositionId.get(launchId) ?? null : null,
          claim_tx_hash: isAutoClaimBurn ? log.transactionHash! : null,
        },
        { onConflict: "tx_hash,log_index" }
      );
      if (error) {
        console.error(`[${cfg.slug}] token_burns upsert failed for ${log.transactionHash}:`, error);
      } else {
        inserted++;
      }
    }
  }
  console.log(`[${cfg.slug}] scanned ${scanned} transfer log(s), upserted ${inserted} burn row(s)`);
}

async function main() {
  for (const cfg of chains) {
    try {
      await backfillChain(cfg);
    } catch (err) {
      console.error(`[${cfg.slug}] backfill failed:`, err);
    }
  }
  console.log("Backfill complete.");
}

main();
