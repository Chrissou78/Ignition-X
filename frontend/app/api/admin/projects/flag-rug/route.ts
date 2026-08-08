import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyAdmin } from "@/lib/adminAuth";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// Declares a launch as rugged — shown as a warning badge on the leaderboard
// (both the project row itself, and any builder row for that launch's
// creator, derived client-side rather than stored twice — see
// indexer/migrations/2026-08-08-rugged-launches.sql's comment). unique
// (launch_id) means re-flagging an already-flagged launch just updates the
// reason/flagged_at rather than erroring.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, launchId, reason } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!launchId) {
    return NextResponse.json({ error: "Missing launchId" }, { status: 400 });
  }

  const { data: launch } = await supabaseAdmin.from("launches").select("id, chain_id").eq("id", launchId).maybeSingle();
  if (!launch) return NextResponse.json({ error: "Launch not found" }, { status: 404 });

  const { error } = await supabaseAdmin.from("rugged_launches").upsert(
    {
      chain_id: launch.chain_id,
      launch_id: launch.id,
      reason: typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 500) : null,
      flagged_by: wallet,
      flagged_at: new Date().toISOString(),
    },
    { onConflict: "launch_id" }
  );

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
