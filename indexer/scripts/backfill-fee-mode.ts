// One-off: set launches.fee_mode for every launch already indexed, from the
// chain. Safe to re-run — it only writes what the chain says, and reports
// (never guesses) any launch whose fee target matches neither its pool nor
// its vault.
//
//   cd indexer && npx tsx scripts/backfill-fee-mode.ts            # dry run, prints what it would write
//   cd indexer && npx tsx scripts/backfill-fee-mode.ts --apply    # writes
//
// Run AFTER applying migrations/2026-10-02-launch-fee-mode-cto.sql.
import "dotenv/config";
import { createPublicClient, http } from "viem";
import { chains } from "../src/config/chains.js";
import { supabase } from "../src/lib/supabase.js";
import { resolveFeeMode } from "../src/feeMode.js";

const apply = process.argv.includes("--apply");
const PAGE = 1000;

const feeLockerAbi = [
  { type: "function", name: "feeLocker", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" },
] as const;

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
  const feeLocker = await client.readContract({ address: cfg.factoryAddress, abi: feeLockerAbi, functionName: "feeLocker" });

  const counts = { stakers: 0, creator: 0, unresolved: 0, mismatched: 0, unchanged: 0, errors: 0 };

  for (let from = 0; ; from += PAGE) {
    const { data: rows, error } = await supabase
      .from("launches")
      .select("id, token_address, position_id, fee_mode")
      .eq("chain_id", chainRow.id)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    if (!rows || rows.length === 0) break;

    for (const row of rows) {
      try {
        const { token, mode, target } = await resolveFeeMode(client, cfg.factoryAddress, feeLocker, BigInt(row.position_id));
        // Position ids reset on every factory deploy, so an older generation's
        // launch can point at a position that now belongs to a different token.
        if (token.toLowerCase() !== String(row.token_address).toLowerCase()) {
          console.warn(`[${cfg.slug}] position/token mismatch: ${row.token_address} has position ${row.position_id}, which is ${token}'s — skipped`);
          counts.mismatched++;
          continue;
        }
        if (!mode) {
          console.warn(`[${cfg.slug}] ${row.token_address}: fee target ${target} is neither its pool nor its vault — left as ${row.fee_mode ?? "null"}`);
          counts.unresolved++;
          continue;
        }
        counts[mode]++;
        if (mode === row.fee_mode) {
          counts.unchanged++;
          continue;
        }
        console.log(`[${cfg.slug}] ${row.token_address} ${row.fee_mode ?? "null"} → ${mode}`);
        if (apply) {
          const { error: updateError } = await supabase.from("launches").update({ fee_mode: mode }).eq("id", row.id);
          if (updateError) {
            console.error(`[${cfg.slug}] update failed for ${row.token_address}:`, updateError);
            counts.errors++;
          }
        }
      } catch (err) {
        console.error(`[${cfg.slug}] could not resolve ${row.token_address} (position ${row.position_id}):`, err);
        counts.errors++;
      }
    }

    if (rows.length < PAGE) break;
  }

  console.log(
    `[${cfg.slug}] stakers ${counts.stakers}, creator ${counts.creator}, unresolved ${counts.unresolved}, ` +
      `mismatched ${counts.mismatched}, unchanged ${counts.unchanged}, errors ${counts.errors}`
  );
}
