// One-time backfill for public.hourly_stats (see migrations/2026-08-02-
// hourly-stats.sql) — the live scheduler in hourlyStats.ts only fills in the
// current + previous hour going forward, so the ~24h window the analytics
// modal's "daily" view needs won't have data yet right after this table is
// created. Fills the last 25 hours (one hour of slack over the 24h window
// the view actually reads) once. Safe to re-run: refreshHour() upserts per
// (chain_id, hour).
import "dotenv/config";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { refreshHour } from "./hourlyStats.js";

const HOUR_MS = 3600_000;
const BACKFILL_HOURS = 25;

function utcHourStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()));
}

async function backfillChain(cfg: (typeof chains)[number]) {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  const currentHour = utcHourStart(new Date());
  let count = 0;
  for (let i = BACKFILL_HOURS - 1; i >= 0; i--) {
    await refreshHour(cfg, chainRow.id, new Date(currentHour.getTime() - i * HOUR_MS));
    count++;
  }
  console.log(`[${cfg.slug}] backfilled ${count} hour(s) of hourly_stats`);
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
