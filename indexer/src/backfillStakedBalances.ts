// One-time backfill for the staked_balances ledger (see migration
// 2026-07-31-staked-balances.sql). indexer.ts only applies Staked/Unstaked/
// BonusConverted events going forward from wherever its checkpoint currently
// sits — this script walks each existing launch's staking pool from the
// pool's own first block (its creation is part of the same TokenLaunched tx,
// so the launch's own block_number is a safe starting point) so wallets that
// staked before this ledger existed aren't stuck showing "no holdings" for a
// token they still have real tokens locked in. Safe to re-run:
// apply_stake_delta is idempotent (keyed on tx_hash+log_index).
import "dotenv/config";
import { createPublicClient, http, getAddress } from "viem";
import { chains } from "./config/chains.js";
import { stakingPoolEventsAbi } from "./abis/events.js";
import { supabase } from "./lib/supabase.js";

const MAX_BLOCK_RANGE = 5000n;

async function backfillChain(cfg: (typeof chains)[number]) {
  const client = createPublicClient({ transport: http(cfg.rpcUrl) });

  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  const { data: positions } = await supabase
    .from("fee_locker_positions")
    .select("launch_id, staking_pool_address, launches!inner(chain_id, block_number)")
    .eq("launches.chain_id", chainRow.id)
    .not("staking_pool_address", "is", null);
  if (!positions || positions.length === 0) {
    console.log(`[${cfg.slug}] no staking pools known yet, nothing to backfill`);
    return;
  }

  const latest = await client.getBlockNumber();

  for (const pos of positions as any[]) {
    const poolAddress = getAddress(pos.staking_pool_address);
    const startBlock = BigInt(pos.launches.block_number);
    console.log(`[${cfg.slug}] backfilling staking events for launch ${pos.launch_id} (pool ${poolAddress}) from block ${startBlock}...`);

    let fromBlock = startBlock;
    let appliedCount = 0;

    while (fromBlock <= latest) {
      const toBlock = fromBlock + MAX_BLOCK_RANGE < latest ? fromBlock + MAX_BLOCK_RANGE : latest;

      const logs = await client.getLogs({
        address: poolAddress,
        events: stakingPoolEventsAbi,
        fromBlock,
        toBlock,
      });

      for (const log of logs) {
        let user: string;
        let delta: bigint;
        if (log.eventName === "Staked") {
          ({ user } = log.args as any);
          delta = (log.args as any).amount as bigint;
        } else if (log.eventName === "Unstaked") {
          ({ user } = log.args as any);
          delta = -((log.args as any).amount as bigint);
        } else if (log.eventName === "BonusConverted") {
          user = (log.args as any).user;
          delta = (log.args as any).tokensOut as bigint;
        } else {
          continue;
        }
        if (delta === 0n) continue;

        const { error } = await supabase.rpc("apply_stake_delta", {
          p_chain_id: chainRow.id,
          p_launch_id: pos.launch_id,
          p_wallet: getAddress(user),
          p_delta: delta.toString(),
          p_tx_hash: log.transactionHash!,
          p_log_index: log.logIndex!,
        });
        if (error) {
          console.error(`[${cfg.slug}] apply_stake_delta failed for launch ${pos.launch_id}:`, error);
        } else {
          appliedCount++;
        }
      }

      fromBlock = toBlock + 1n;
    }

    console.log(`[${cfg.slug}] launch ${pos.launch_id}: applied ${appliedCount} staking events`);
  }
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
