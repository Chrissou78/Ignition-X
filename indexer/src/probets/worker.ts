// The PROBETS worker. Runs as its own PM2 process, hoodxchange-probets.
//
// Every minute: fixtures, close times, auto-open, close and void, settle,
// watchdog — in that order, so a market is closed on its corrected time and
// a game that just finished settles in the same tick. Every ten seconds: the
// bond kinds alone. One mutex covers both, so two passes can never try to
// settle the same market at once.
//
//   npx tsx src/probets/worker.ts           run forever
//   npx tsx src/probets/worker.ts --once    one tick, print the report, exit
import "dotenv/config";
import { supabase } from "../lib/supabase.js";
import { syncFixtures } from "./fixtures.js";
import { autoOpenMarkets } from "./autoOpen.js";
import { syncCloseTimes } from "./closeTimes.js";
import { closeAndVoid } from "./closeAndVoid.js";
import { settleMarkets } from "./settleJob.js";
import { watchdog } from "./watchdog.js";
import type { WorkerReport } from "./shared.js";

const TICK_MS = 60_000;
const BOND_TICK_MS = 10_000;
const BOND_KINDS = ["token_bonds", "next_bond"];

let busy = false;

async function tick(): Promise<WorkerReport> {
  const now = Date.now();
  const fixtures = await syncFixtures(supabase, now);
  const closes = await syncCloseTimes(supabase, now);
  const opened = await autoOpenMarkets(supabase, now);
  const closed = await closeAndVoid(supabase, now);
  const settled = await settleMarkets(supabase, now);

  const report: WorkerReport = {
    ranAt: new Date(now).toISOString(),
    scoreboardPulled: fixtures.scoreboardPulled,
    reason: fixtures.reason,
    nextDue: fixtures.nextDue,
    fixturesUpserted: fixtures.fixturesUpserted,
    leaguesFailed: fixtures.leaguesFailed,
    marketsOpened: opened.opened,
    closeTimesMoved: closes.moved,
    lateBetsRefunded: closes.refunded,
    marketsClosed: closed.closed,
    voided: closed.voided,
    settled: settled.settled,
    problems: [...fixtures.problems, ...closes.problems, ...opened.problems, ...closed.problems, ...settled.problems],
  };

  await watchdog(supabase, now, report.problems);
  await supabase.from("probets_sync_state").upsert(
    {
      id: 1,
      last_run_at: report.ranAt,
      last_reason: `${report.reason}${report.scoreboardPulled ? " (pulled)" : ""}`,
      last_report: report,
    },
    { onConflict: "id" }
  );
  return report;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (busy) return undefined;
  busy = true;
  try {
    return await fn();
  } catch (err: any) {
    console.error(`[probets] tick failed: ${err?.stack ?? err}`);
    return undefined;
  } finally {
    busy = false;
  }
}

if (process.argv.includes("--once")) {
  const report = await tick();
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log("[probets] worker started");
await guarded(tick);
setInterval(() => void guarded(tick), TICK_MS);
setInterval(() => void guarded(async () => {
  const { settled, problems } = await settleMarkets(supabase, Date.now(), BOND_KINDS);
  for (const s of settled) console.log(`[probets] settled market ${s.marketId} → ${s.outcome} (${s.source})`);
  for (const p of problems) console.error(`[probets] ${p}`);
}), BOND_TICK_MS);
