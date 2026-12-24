// Per-account Alchemy compute-unit usage, plus the keeper wallet's gas balance, for the admin strip on the home page. Admin session token required.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/server/adminSession";
import { getAlchemyUsage } from "@/lib/server/alchemyUsage";
import { getKeeperStatus } from "@/lib/server/keeperStatus";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!verifyAdminSession(token)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const [accounts, keeper] = await Promise.all([getAlchemyUsage(), getKeeperStatus()]);
  return NextResponse.json({ accounts, keeper, fetchedAt: new Date().toISOString() }, { headers: { "cache-control": "no-store" } });
}
