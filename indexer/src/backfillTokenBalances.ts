// One-time backfill for the accurate token_balances ledger (see migration
// 2026-07-29-accurate-token-balances.sql). indexer.ts only applies transfers
// going forward from wherever its checkpoint currently sits — this script
// walks each existing launch's FULL Transfer history from its own launch
// block, so balances are exact for activity that predates the ledger
// existing at all. Safe to re-run: apply_token_transfer is idempotent
// (keyed on tx_hash+log_index).
import "dotenv/config";
import { createPublicClient, http, getAddress } from "viem";
import { chains } from "./config/chains.js";
import { requireV1Factory } from "./lib/v1Stack.js";
import { erc20TransferEventAbi } from "./abis/events.js";
import { supabase } from "./lib/supabase.js";

const MAX_BLOCK_RANGE = 5000n;

const launchFactoryAbi = [
  { type: "function", name: "feeLocker", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" },
] as const;
const feeLockerAbi = [
  {
    type: "function",
    name: "positions",
    inputs: [{ type: "uint256", name: "positionId" }],
    outputs: [
      { type: "uint256", name: "tokenId" },
      { type: "address", name: "projectToken" },
      { type: "address", name: "weth" },
      { type: "address", name: "stakingPool" },
      { type: "bool", name: "exists" },
      { type: "uint256", name: "totalTokenBurned" },
      { type: "uint256", name: "burnCount" },
      { type: "uint256", name: "totalTokenClaimedToStaking" },
      { type: "uint256", name: "totalWethClaimedToStaking" },
      { type: "uint256", name: "totalWethClaimedToPlatform" },
      { type: "uint256", name: "claimCount" },
    ],
    stateMutability: "view",
  },
] as const;

async function backfillChain(cfg: (typeof chains)[number]) {
  const client = createPublicClient({ transport: http(cfg.rpcUrl) });

  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  const { data: launches } = await supabase
    .from("launches")
    .select("id, token_address, position_id, block_number")
    .eq("chain_id", chainRow.id)
    // V1 launches only: the FeeLocker read below needs a position, which a V2
    // launch does not have. V2 balances come from v2/ingest.ts and its backfill.
    .not("pool_address", "is", null);
  if (!launches || launches.length === 0) {
    console.log(`[${cfg.slug}] no launches, nothing to backfill`);
    return;
  }

  const latest = await client.getBlockNumber();

  // staking_pool_address backfill — read directly off FeeLocker rather than
  // re-scanning PositionLocked history, one view call per launch.
  requireV1Factory(cfg);
  const feeLockerAddress = (await client.readContract({
    address: cfg.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "feeLocker",
  })) as `0x${string}`;

  for (const launch of launches) {
    try {
      const pos = await client.readContract({
        address: feeLockerAddress,
        abi: feeLockerAbi,
        functionName: "positions",
        args: [BigInt(launch.position_id)],
      });
      const stakingPool = (pos as any)[3] as `0x${string}`;
      const exists = (pos as any)[4] as boolean;
      if (exists) {
        await supabase
          .from("fee_locker_positions")
          .update({ staking_pool_address: getAddress(stakingPool) })
          .eq("launch_id", launch.id);
      }
    } catch (err) {
      console.error(`[${cfg.slug}] failed to backfill staking_pool_address for launch ${launch.id}:`, err);
    }

    console.log(`[${cfg.slug}] backfilling transfers for launch ${launch.id} (${launch.token_address}) from block ${launch.block_number}...`);

    let fromBlock = BigInt(launch.block_number);
    let appliedCount = 0;

    while (fromBlock <= latest) {
      const toBlock = fromBlock + MAX_BLOCK_RANGE < latest ? fromBlock + MAX_BLOCK_RANGE : latest;

      const logs = await client.getLogs({
        address: getAddress(launch.token_address) as `0x${string}`,
        events: erc20TransferEventAbi,
        fromBlock,
        toBlock,
      });

      for (const log of logs) {
        if (log.eventName !== "Transfer") continue;
        const { from, to, value } = log.args as any;
        if ((value as bigint) === 0n) continue;

        const { error } = await supabase.rpc("apply_token_transfer", {
          p_chain_id: chainRow.id,
          p_launch_id: launch.id,
          p_token_address: getAddress(launch.token_address),
          p_from: getAddress(from),
          p_to: getAddress(to),
          p_value: (value as bigint).toString(),
          p_tx_hash: log.transactionHash!,
          p_log_index: log.logIndex!,
        });
        if (error) {
          console.error(`[${cfg.slug}] apply_token_transfer failed for launch ${launch.id}:`, error);
        } else {
          appliedCount++;
        }
      }

      fromBlock = toBlock + 1n;
    }

    console.log(`[${cfg.slug}] launch ${launch.id}: applied ${appliedCount} transfers`);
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
