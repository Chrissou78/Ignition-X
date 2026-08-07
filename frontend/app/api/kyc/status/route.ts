// frontend/app/api/kyc/status/route.ts
// Read-only status lookup — GET /api/kyc/status?chainId=...&wallet=...
// Returns every application row for this wallet (one per level requested),
// never PII (the encrypted fields aren't selected at all).
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getChainConfigByChainId } from "@/config/chains";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function GET(req: NextRequest) {
  const chainId = req.nextUrl.searchParams.get("chainId");
  const wallet = req.nextUrl.searchParams.get("wallet");

  if (!chainId || !wallet) {
    return NextResponse.json({ error: "Missing chainId/wallet" }, { status: 400 });
  }

  const chainConfig = getChainConfigByChainId(Number(chainId));
  if (!chainConfig) {
    return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  }

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chainConfig.slug).single();
  if (!chainRow) return NextResponse.json({ applications: [] });

  const { data, error } = await supabaseAdmin
    .from("kyc_applications")
    .select("id, level, status, auto_approved, rejection_reason, onchain_registered, created_at, updated_at")
    .eq("chain_id", chainRow.id)
    .eq("wallet_address", wallet)
    .order("level", { ascending: true });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ applications: data ?? [] });
}
