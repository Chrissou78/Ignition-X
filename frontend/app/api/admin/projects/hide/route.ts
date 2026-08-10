import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyAdmin } from "@/lib/adminAuth";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// Hides a launch from every public listing (main page, leaderboard, the
// token-locker dropdowns, etc.) — see indexer/migrations/2026-08-10-
// hidden-launches.sql's comment. unique (launch_id) means re-hiding an
// already-hidden launch just updates hidden_by/hidden_at rather than
// erroring.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, launchId } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!launchId) {
    return NextResponse.json({ error: "Missing launchId" }, { status: 400 });
  }

  const { data: launch } = await supabaseAdmin.from("launches").select("id, chain_id").eq("id", launchId).maybeSingle();
  if (!launch) return NextResponse.json({ error: "Launch not found" }, { status: 404 });

  const { error } = await supabaseAdmin.from("hidden_launches").upsert(
    {
      chain_id: launch.chain_id,
      launch_id: launch.id,
      hidden_by: wallet,
      hidden_at: new Date().toISOString(),
    },
    { onConflict: "launch_id" }
  );

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
