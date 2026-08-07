// frontend/app/api/admin/kyc/reject/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyAdmin } from "@/lib/adminAuth";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function POST(req: NextRequest) {
  const { wallet, signature, timestamp, applicationId, reason } = await req.json();
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!applicationId) return NextResponse.json({ error: "Missing applicationId" }, { status: 400 });

  const { error } = await supabaseAdmin
    .from("kyc_applications")
    .update({
      status: "rejected",
      rejection_reason: reason ?? null,
      reviewed_by: wallet,
      reviewed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", applicationId);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
