// One-time backfill for launches.graduated/graduated_at/eth_collected_running
// (see migrations/2026-08-08-sticky-graduation.sql) — the live tracker wired
// into indexer.ts's swap loop only accumulates going forward from whenever
// it started running, so every launch's FULL swap history needs replaying
// once here to correctly recover:
//   (a) whether it ever crossed GRADUATION_ETH_THRESHOLD in the past, even
//       if net sells since have pulled its live balance back down (the
//       exact bug this whole migration fixes — a naive "read the current
//       on-chain balance" backfill would silently miss exactly these
//       cases), and
//   (b) the correct current eth_collected_running baseline for the live
//       tracker to keep adding to afterward.
import "dotenv/config";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";

// Must match frontend/lib/launchConstants.ts's GRADUATION_ETH_THRESHOLD.
const GRADUATION_ETH_THRESHOLD = 4.2;
const SWAP_PAGE_SIZE = 1000;

async function fetchAllSwaps(launchId: number) {
  const rows: { amount0: string; amount1: string; timestamp: string }[] = [];
  for (let offset = 0; ; offset += SWAP_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("swaps")
      .select("amount0, amount1, timestamp")
      .eq("launch_id", launchId)
      .order("timestamp", { ascending: true })
      .range(offset, offset + SWAP_PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < SWAP_PAGE_SIZE) break;
  }
  return rows;
}

async function backfillLaunch(launchId: number, wethAddress: string, tokenAddress: string) {
  const swaps = await fetchAllSwaps(launchId);

  const projectTokenIsToken0 = BigInt(tokenAddress) < BigInt(wethAddress);

  let runningWei = 0n;
  let graduated = false;
  let graduatedAt: string | null = null;

  for (const s of swaps) {
    const wethDeltaWei = projectTokenIsToken0 ? BigInt(s.amount1) : BigInt(s.amount0);
    runningWei += wethDeltaWei;
    const runningEth = Number(runningWei) / 1e18;
    if (!graduated && runningEth >= GRADUATION_ETH_THRESHOLD) {
      graduated = true;
      graduatedAt = s.timestamp;
    }
  }

  const runningEthFinal = Number(runningWei) / 1e18;

  const { error } = await supabase
    .from("launches")
    .update({
      eth_collected_running: runningEthFinal,
      graduated,
      graduated_at: graduatedAt,
    })
    .eq("id", launchId);
  if (error) throw error;

  return { swapCount: swaps.length, graduated, runningEthFinal };
}

async function main() {
  for (const cfg of chains) {
    const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
    if (!chainRow) {
      console.log(`[${cfg.slug}] no chain row yet, skipping`);
      continue;
    }
    const { data: launches } = await supabase
      .from("launches")
      .select("id, token_address")
      .eq("chain_id", chainRow.id)
      // V1 launches only: replaying raw WETH-side amounts would overwrite a V2
      // launch's running ETH value (kept by v2/ingest.ts) with nonsense.
      .not("pool_address", "is", null);
    if (!launches || launches.length === 0) {
      console.log(`[${cfg.slug}] no launches yet, nothing to backfill`);
      continue;
    }
    for (const l of launches) {
      try {
        const result = await backfillLaunch(l.id, cfg.wethAddress, l.token_address);
        console.log(
          `[${cfg.slug}] launch ${l.id}: ${result.swapCount} swap(s) replayed, ` +
            `graduated=${result.graduated}, eth_collected_running=${result.runningEthFinal.toFixed(4)}`
        );
      } catch (err) {
        console.error(`[${cfg.slug}] launch ${l.id}: backfill failed:`, err);
      }
    }
  }
  console.log("Backfill complete.");
}

main();
