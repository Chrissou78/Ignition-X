// frontend/app/api/dex-paid/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isAddress, getAddress } from "viem";
import { getChainConfig } from "@/config/chains";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

interface DexOrder {
  type: string;
  status: string;
}

// Paying for a Dexscreener token profile is permanent and irreversible, so
// this flag only ever latches on: once it's true in the DB we answer from
// there and never call Dexscreener for that token again.
//
// Unauthenticated on purpose — the client can't assert the flag, it only
// asks us to check. The value written always comes from Dexscreener's own
// API response, never from the request body, so there's nothing for a
// caller to forge; the worst they can do is trigger a lookup.
export async function GET(req: NextRequest) {
  const chainSlug = req.nextUrl.searchParams.get("chain");
  const tokenAddress = req.nextUrl.searchParams.get("token");

  if (!chainSlug || !tokenAddress || !isAddress(tokenAddress)) {
    return NextResponse.json({ error: "Invalid chain/token" }, { status: 400 });
  }

  const chainConfig = getChainConfig(chainSlug);
  if (!chainConfig) {
    return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
  }
  // Chains Dexscreener doesn't index can never be paid — don't bother.
  if (!chainConfig.dexscreenerSlug) {
    return NextResponse.json({ dexPaid: false });
  }

  const checksummed = getAddress(tokenAddress);

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chainSlug).single();
  if (!chainRow) return NextResponse.json({ dexPaid: false });

  const { data: existing } = await supabaseAdmin
    .from("launch_metadata")
    .select("dex_paid")
    .eq("chain_id", chainRow.id)
    .eq("token_address", checksummed)
    .maybeSingle();

  if (existing?.dex_paid) {
    return NextResponse.json({ dexPaid: true, cached: true });
  }

  let dexPaid = false;
  try {
    const res = await fetch(
      `https://api.dexscreener.com/orders/v1/${chainConfig.dexscreenerSlug}/${checksummed}`,
      { cache: "no-store" }
    );
    if (res.ok) {
      const orders: DexOrder[] = (await res.json())?.orders ?? [];
      dexPaid = orders.some((o) => o.type === "tokenProfile" && o.status === "approved");
    }
  } catch {
    // Dexscreener unreachable — report not-paid for now rather than failing
    // the page; this is retried on the next load since nothing was latched.
    return NextResponse.json({ dexPaid: false });
  }

  // Only ever writes `true` — there's no path that flips a paid token back
  // to unpaid, so a transient API hiccup can't erase a known-good flag.
  if (dexPaid && existing) {
    await supabaseAdmin
      .from("launch_metadata")
      .update({ dex_paid: true })
      .eq("chain_id", chainRow.id)
      .eq("token_address", checksummed);
  }

  return NextResponse.json({ dexPaid });
}
