import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyAdmin } from "@/lib/adminAuth";
import { adminListFilter, isV2EnabledAnywhere } from "@/lib/v2/listing";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

// Admin project list — every launch across every chain, most recent first.
// POST (not GET) because the signed-message auth payload needs a body;
// this only ever reads, never writes.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  // The V2 columns are only selected when V2 is on: with it off the migration that adds them may not be applied
  // yet, and a select naming a missing column fails the whole list. adminListFilter leaves V2 rows out while
  // V2 is off (see lib/v2/listing.ts).
  const v2Columns = isV2EnabledAnywhere() ? ", version, pool_id, pair_symbol, base_dest, tax_dest, stealth_until" : "";
  const { data, error } = await adminListFilter(
    supabaseAdmin
      .from("launches")
      .select(
        `id, token_address, position_id, pool_address, creator, name, symbol, timestamp, fee_mode, cto_at, cto_reason${v2Columns}, chains(slug, name), fee_locker_positions(staking_pool_address), rugged_launches(reason, flagged_by, flagged_at), hidden_launches(hidden_by, hidden_at)`
      ),
  )
    // Chain order, matching the public launches list — see lib/chainOrder.ts.
    .order("block_number", { ascending: false })
    .order("id", { ascending: false })
    .limit(500);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ projects: data ?? [] });
}
