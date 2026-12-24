// One-off: set launches.fee_mode for every launch already indexed, from the
// chain. Safe to re-run — it only writes what the chain says, and reports
// (never guesses) any launch whose fee target can't be pinned down.
//
// It resolves BY TOKEN, not by launches.position_id: a position id only means
// something against the FeeLocker that issued it, and launches from earlier
// factory generations can carry ids that now name a different token. Instead
// the launch's own reward target (staking pool or creator vault) is asked
// which locker and position feed it, and that locker says who it pays.
//
//   cd indexer && npx tsx scripts/backfill-fee-mode.ts            # dry run, prints what it would write
//   cd indexer && npx tsx scripts/backfill-fee-mode.ts --apply    # writes
//
// Run AFTER applying migrations/2026-10-02-launch-fee-mode-cto.sql.
import "dotenv/config";
import { createPublicClient, getAddress, http } from "viem";
import { chains } from "../src/config/chains.js";
import { supabase } from "../src/lib/supabase.js";
import { factoryChain, resolveFeeModeForToken } from "../src/feeMode.js";

const apply = process.argv.includes("--apply");
const PAGE = 1000;

console.log(apply ? "APPLY mode: writing fee_mode." : "Dry run: nothing is written. Pass --apply to write.");

for (const cfg of chains) {
  if (!cfg.factoryAddress) continue;

  const { data: chainRow, error: chainError } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (chainError) throw chainError;
  if (!chainRow) {
    console.warn(`[${cfg.slug}] no chains row, skipping.`);
    continue;
  }

  const client = createPublicClient({ transport: http(cfg.rpcUrl) });
  // One chain's RPC trouble must not stop the others from being backfilled.
  let chain: `0x${string}`[];
  try {
    chain = await factoryChain(client, cfg.factoryAddress);
  } catch (err) {
    console.error(`[${cfg.slug}] could not read the factory chain — skipping this chain:`, err);
    continue;
  }
  console.log(`[${cfg.slug}] factory chain: ${chain.join(" -> ")}`);

  // by-mode totals are over resolved launches; changed + unchanged is the same
  // set split another way, so the two groups are not meant to be added together.
  const counts = { stakers: 0, creator: 0, inferred: 0, changed: 0, unchanged: 0, unresolved: 0, mismatched: 0, errors: 0 };

  for (let from = 0; ; from += PAGE) {
    const { data: rows, error } = await supabase
      .from("launches")
      .select("id, token_address, fee_mode, fee_locker_positions(staking_pool_address)")
      .eq("chain_id", chainRow.id)
      // V1 launches only: a V2 launch's fee_mode comes from its own launch
      // event and CTO (v2/ingest.ts), not from a V1 FeeLocker.
      .not("pool_address", "is", null)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    if (!rows || rows.length === 0) break;

    for (const row of rows as any[]) {
      const label = String(row.token_address);
      // One-to-one on launch_id, but PostgREST may hand it back as a list.
      const flp = Array.isArray(row.fee_locker_positions) ? row.fee_locker_positions[0] : row.fee_locker_positions;
      try {
        const token = getAddress(row.token_address) as `0x${string}`;
        const result = await resolveFeeModeForToken(client, chain, token, flp?.staking_pool_address ?? null);
        if (result.status === "mismatch") {
          console.warn(`[${cfg.slug}] ${token}: position/token mismatch — ${result.detail} — skipped`);
          counts.mismatched++;
          continue;
        }
        if (result.status === "unresolved") {
          console.warn(`[${cfg.slug}] ${token}: unresolved — ${result.detail} — left as ${row.fee_mode ?? "null"}`);
          counts.unresolved++;
          continue;
        }
        counts[result.mode]++;
        if (result.via === "pre-creator-mode inference") counts.inferred++;
        if (result.mode === row.fee_mode) {
          counts.unchanged++;
          continue;
        }
        const how = result.via === "locker" ? "" : " (pre-creator-mode inference)";
        console.log(`[${cfg.slug}] ${token} ${row.fee_mode ?? "null"} → ${result.mode}${how}`);
        if (apply) {
          const { error: updateError } = await supabase.from("launches").update({ fee_mode: result.mode }).eq("id", row.id);
          if (updateError) {
            // A failed write counts only as an error, not as written.
            console.error(`[${cfg.slug}] update failed for ${token}:`, updateError);
            counts.errors++;
            continue;
          }
        }
        counts.changed++;
      } catch (err) {
        console.error(`[${cfg.slug}] could not resolve ${label}:`, err);
        counts.errors++;
      }
    }

    if (rows.length < PAGE) break;
  }

  console.log(
    `[${cfg.slug}] resolved ${counts.stakers + counts.creator} (stakers ${counts.stakers}, of which ${counts.inferred} inferred pre-creator-mode; creator ${counts.creator}); ` +
      `of those ${counts.changed} ${apply ? "written" : "to write"}, ${counts.unchanged} already correct. ` +
      `Not resolved: ${counts.unresolved} unresolved, ${counts.mismatched} mismatched. Errors: ${counts.errors}`
  );
}
