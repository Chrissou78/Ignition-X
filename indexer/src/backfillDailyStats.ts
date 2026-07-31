// One-time backfill for public.daily_stats (see migrations/2026-08-01-daily-
// stats.sql) — the live scheduler in dailyStats.ts only ever fills in
// TODAY's row going forward, so every day before this table existed needs
// walking once here. Safe to re-run: refreshDay() upserts per (chain_id,
// day), so re-running just recomputes the same rows.
import "dotenv/config";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { refreshDay } from "./dailyStats.js";

function utcDayStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

async function backfillChain(cfg: (typeof chains)[number]) {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  const { data: earliestLaunch } = await supabase
    .from("launches")
    .select("timestamp")
    .eq("chain_id", chainRow.id)
    .order("timestamp", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!earliestLaunch) {
    console.log(`[${cfg.slug}] no launches yet, nothing to backfill`);
    return;
  }

  const start = utcDayStart(new Date(earliestLaunch.timestamp));
  const today = utcDayStart(new Date());

  let day = start;
  let count = 0;
  while (day.getTime() <= today.getTime()) {
    await refreshDay(cfg, chainRow.id, day);
    count++;
    day = new Date(day.getTime() + 86_400_000);
  }
  console.log(`[${cfg.slug}] backfilled ${count} day(s) of daily_stats`);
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
