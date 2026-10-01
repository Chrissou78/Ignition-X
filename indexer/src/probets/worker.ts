// The PROBETS worker. Runs as its own PM2 process, hoodxchange-probets.
//
// Every minute: fixtures, close times, auto-open, close and void, settle,
// watchdog — in that order, so a market is closed on its corrected time and
// a game that just finished settles in the same tick. Every ten seconds: close
// any bond market whose token just graduated, check it, settle it. One mutex
// covers both, so two passes can never try to settle the same market at once.
//
//   npx tsx src/probets/worker.ts           run forever
//   npx tsx src/probets/worker.ts --once    one tick, print the report, exit
import "dotenv/config";
import { supabase } from "../lib/supabase.js";
import { syncFixtures } from "./fixtures.js";
import { autoOpenMarkets } from "./autoOpen.js";
import { syncCloseTimes } from "./closeTimes.js";
import { closeAndVoid } from "./closeAndVoid.js";
import { closeGraduatedBondMarkets } from "./bondEarlyClose.js";
import { settleMarkets } from "./settleJob.js";
import { watchdog } from "./watchdog.js";
import type { WorkerReport } from "./shared.js";

const TICK_MS = 60_000;
const BOND_TICK_MS = 10_000;
const BOND_KINDS = ["token_bonds", "next_bond"];

let busy = false;

/** Run one pass; if it throws, record why and carry on with the next. A pass
 *  that fails every minute must not stop settlement — or the watchdog that
 *  would alert about it. */
async function step<T>(name: string, problems: string[], fallback: T, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: any) {
    problems.push(`${name} crashed: ${err?.message ?? String(err)}`);
    return fallback;
  }
}

async function tick(): Promise<WorkerReport> {
  const now = Date.now();
  const crashed: string[] = [];
  const fixtures = await step("Fixtures", crashed, {
    scoreboardPulled: false, reason: "fixtures pass crashed", nextDue: "now",
    fixturesUpserted: 0, leaguesFailed: [] as string[], problems: [] as string[],
  }, () => syncFixtures(supabase, now));
  const closes = await step("Close times", crashed, { moved: 0, refunded: 0, problems: [] as string[] },
    () => syncCloseTimes(supabase, now));
  const opened = await step("Auto-open", crashed, { opened: 0, problems: [] as string[] },
    () => autoOpenMarkets(supabase, now));
  const early = await step("Bond early close", crashed, { closed: 0, refunded: 0, problems: [] as string[] },
    () => closeGraduatedBondMarkets(supabase, now));
  const closed = await step("Close and void", crashed, { closed: 0, voided: [] as WorkerReport["voided"], problems: [] as string[] },
    () => closeAndVoid(supabase, now));
  const settled = await step("Settle", crashed, { settled: [] as WorkerReport["settled"], problems: [] as string[] },
    () => settleMarkets(supabase, now));

  const report: WorkerReport = {
    ranAt: new Date(now).toISOString(),
    scoreboardPulled: fixtures.scoreboardPulled,
    reason: fixtures.reason,
    nextDue: fixtures.nextDue,
    fixturesUpserted: fixtures.fixturesUpserted,
    leaguesFailed: fixtures.leaguesFailed,
    marketsOpened: opened.opened,
    closeTimesMoved: closes.moved,
    lateBetsRefunded: closes.refunded + early.refunded,
    marketsClosed: closed.closed + early.closed,
    voided: closed.voided,
    settled: settled.settled,
    problems: [...crashed, ...fixtures.problems, ...closes.problems, ...opened.problems, ...early.problems, ...closed.problems, ...settled.problems],
  };

  await step("Watchdog", report.problems, undefined, () => watchdog(supabase, now, report.problems));
  const { error: reportError } = await supabase.from("probets_sync_state").upsert(
    {
      id: 1,
      last_run_at: report.ranAt,
      last_reason: `${report.reason}${report.scoreboardPulled ? " (pulled)" : ""}`,
      last_report: report,
    },
    { onConflict: "id" }
  );
  if (reportError) console.error(`[probets] could not record the run: ${reportError.message}`);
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
  const now = Date.now();
  const early = await closeGraduatedBondMarkets(supabase, now);
  const closed = await closeAndVoid(supabase, now);
  const { settled, problems } = await settleMarkets(supabase, now, BOND_KINDS);
  for (const s of settled) console.log(`[probets] settled market ${s.marketId} → ${s.outcome} (${s.source})`);
  for (const p of [...early.problems, ...closed.problems, ...problems]) console.error(`[probets] ${p}`);
}), BOND_TICK_MS);
