// Verify-only endpoint — no data, just confirms a signed message came from
// a wallet in ADMIN_WALLETS. Exists specifically for AdminGate.tsx: every
// other admin-gated feature in this codebase (app/admin/page.tsx, the
// Launch Wizard) gets its REAL enforcement from every subsequent API call
// re-running verifyAdmin() server-side — the client-side "sign to unlock"
// step there is cosmetic. NFT/RWA pages have no equivalent backend calls
// (writes go straight to the chain via wagmi), so without this endpoint
// AdminGate would let any connected wallet through after signing anything,
// not just actual admins.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/adminAuth";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp } = body ?? {};
  const ok = await verifyAdmin(wallet, signature, timestamp);
  return NextResponse.json({ ok });
}
