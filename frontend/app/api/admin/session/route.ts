// Swaps one admin wallet signature (the same message and 5-minute window as every admin call) for a 12-hour session
// token, used by the read-only admin strips so the wallet is not asked to sign on every poll.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/adminAuth";
import { declaredBodyTooLarge } from "@/lib/clientIp";
import { adminSessionSecret, issueAdminSession } from "@/lib/server/adminSession";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  // Three short strings; anything bigger is not a real sign-in, so it is not read.
  if (declaredBodyTooLarge(req, 2048)) return NextResponse.json({ error: "Body too large" }, { status: 413 });
  let body: { wallet?: unknown; signature?: unknown; timestamp?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  const { wallet, signature, timestamp } = body ?? {};
  if (typeof wallet !== "string" || typeof signature !== "string" || typeof timestamp !== "number") {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Not an admin" }, { status: 403 });
  }
  // After the signature check, so a stranger cannot learn from a 500 whether the secret is set.
  if (!adminSessionSecret()) {
    return NextResponse.json({ error: "Server is missing ADMIN_SESSION_SECRET (or SUPABASE_SERVICE_ROLE_KEY to derive it from)" }, { status: 500 });
  }
  return NextResponse.json(issueAdminSession(wallet), { headers: { "cache-control": "no-store" } });
}
