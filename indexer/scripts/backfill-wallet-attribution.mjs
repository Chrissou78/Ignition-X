// One-off backfill: corrects swaps.wallet / swaps.is_fee_liquidation for rows
// written before the indexer started reading PlatformFeeRouterV2's own
// SwapExecuted event. Safe to re-run — only processes rows where wallet is
// still null. Run AFTER applying migrations/2026-07-22-wallet-attribution.sql.
//
// Usage (from the indexer/ directory, with the real .env in place):
//   node scripts/backfill-wallet-attribution.mjs
import "dotenv/config";
import { createPublicClient, http, getAddress } from "viem";
import { createClient } from "@supabase/supabase-js";
import { chains } from "../src/config/chains.js";
import { platformFeeRouterEventsAbi } from "../src/abis/events.js";

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const { data: dbChains, error: chainsError } = await supabase.from("chains").select("*");
if (chainsError) throw chainsError;

const clientByDbChainId = new Map();
const routerByDbChainId = new Map();
for (const dbChain of dbChains) {
  const cfg = chains.find((c) => c.chainId === dbChain.chain_id);
  if (!cfg) {
    console.warn(`No local config for chain_id=${dbChain.chain_id} (slug=${dbChain.slug}) — skipping its rows.`);
    continue;
  }
  clientByDbChainId.set(dbChain.id, createPublicClient({ transport: http(cfg.rpcUrl) }));
  routerByDbChainId.set(dbChain.id, cfg.platformFeeRouterV2Address);
}

const { data: rows, error } = await supabase
  .from("swaps")
  .select("id, chain_id, tx_hash, amount0, amount1, block_number")
  .is("wallet", null)
  .order("id");
if (error) throw error;

console.log(`${rows.length} row(s) need backfilling.`);

// Group by (chain_id, tx_hash) so each tx's SwapExecuted logs are fetched once.
const byTx = new Map();
for (const row of rows) {
  const key = `${row.chain_id}:${row.tx_hash}`;
  const list = byTx.get(key) ?? [];
  list.push(row);
  byTx.set(key, list);
}

let updated = 0;
let fellBackToTxFrom = 0;

for (const [key, txRows] of byTx) {
  const [chainIdStr] = key.split(":");
  const chainId = Number(chainIdStr);
  const client = clientByDbChainId.get(chainId);
  const routerAddress = routerByDbChainId.get(chainId);
  if (!client || !routerAddress) continue;

  const blockNumber = BigInt(txRows[0].block_number);
  const txHash = txRows[0].tx_hash;

  const swapExecutedLogs = await client.getLogs({
    address: routerAddress,
    events: platformFeeRouterEventsAbi,
    fromBlock: blockNumber,
    toBlock: blockNumber,
  });
  const executions = swapExecutedLogs
    .filter((l) => l.eventName === "SwapExecuted" && l.transactionHash === txHash)
    .map((l) => ({
      user: getAddress(l.args.user),
      grossOut: l.args.grossOut,
      feeAmount: l.args.feeAmount,
    }));

  for (const row of txRows) {
    const a0 = BigInt(row.amount0);
    const a1 = BigInt(row.amount1);
    const abs0 = a0 < 0n ? -a0 : a0;
    const abs1 = a1 < 0n ? -a1 : a1;

    let wallet = null;
    let isFeeLiquidation = false;

    const mainMatch = executions.find((e) => e.grossOut === abs0 || e.grossOut === abs1);
    const feeMatch = !mainMatch && executions.find((e) => e.feeAmount === abs0 || e.feeAmount === abs1);

    if (mainMatch) {
      wallet = mainMatch.user;
    } else if (feeMatch) {
      isFeeLiquidation = true;
    } else {
      const tx = await client.getTransaction({ hash: txHash });
      wallet = getAddress(tx.from);
      fellBackToTxFrom++;
    }

    const { error: updateError } = await supabase
      .from("swaps")
      .update({ wallet, is_fee_liquidation: isFeeLiquidation })
      .eq("id", row.id);
    if (updateError) {
      console.error(`row ${row.id} update failed:`, updateError);
      continue;
    }
    updated++;
    console.log(`row ${row.id} (tx ${txHash}): wallet=${wallet} is_fee_liquidation=${isFeeLiquidation}`);
  }
}

console.log(`Done. Updated ${updated} row(s), ${fellBackToTxFrom} via tx.from fallback (no SwapExecuted found).`);
