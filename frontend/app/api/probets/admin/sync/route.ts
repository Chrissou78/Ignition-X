// What the PROBETS worker last did. Read-only.
//
// Syncing and settling used to run here, on a web cron with a shared secret.
// They now run in the worker (indexer/src/probets/worker.ts, PM2 process
// hoodxchange-probets), which records each run in probets_sync_state. This
// route only reports that record to the ops console.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb } from "@/lib/probets/db";
import type { WorkerReport } from "@/lib/probets/types";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  if (!(await verifyAdmin(body?.wallet, body?.signature, body?.timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const { data, error } = await probetsDb
    .from("probets_sync_state")
    .select("last_run_at, last_reason, last_report, feed_failing_since")
    .eq("id", 1)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    lastRunAt: data?.last_run_at ?? null,
    lastReason: data?.last_reason ?? null,
    feedFailingSince: data?.feed_failing_since ?? null,
    report: (data?.last_report as WorkerReport | null) ?? null,
  });
}
