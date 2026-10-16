// Answers "is this one wallet an admin?" for the admin-gated pages' auto sign-in, so the admin list itself
// (ADMIN_WALLETS, server-only) is never published in the browser bundle, where it would name the wallets worth
// targeting. A UX hint only: verifyAdmin() on every admin call is still the security boundary.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { isAdminWallet } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  if (!isAddress(wallet)) return NextResponse.json({ admin: false });
  return NextResponse.json({ admin: isAdminWallet(wallet) }, { headers: { "cache-control": "no-store" } });
}
