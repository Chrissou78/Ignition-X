// The payout queue.
//
// GET lists what is owed. POST records what an operator did about it —
// either "I sent this, here is the hash" or "I rejected this", which puts
// the money back in the user's balance through the ledger rather than by
// editing a number.
//
// Marking a request paid does NOT move funds. The transfer happens from the
// custodial wallet by hand; this only records it. Nothing in the app can
// send from that wallet, which is the point.
import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb, PLATFORM_LEDGER_ACCOUNT } from "@/lib/probets/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  const signature = req.nextUrl.searchParams.get("signature") ?? "";
  const timestamp = Number(req.nextUrl.searchParams.get("timestamp") ?? 0);
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const [queue, balances] = await Promise.all([
    probetsDb
      .from("probets_withdrawals")
      .select("*")
      .order("requested_at", { ascending: false })
      .limit(100),
    probetsDb.from("probets_balances").select("wallet_address, amount").eq("asset", "ETH"),
  ]);

  const rows = balances.data ?? [];
  // What custody must be holding, in ETH: every user balance plus the
  // platform's own accrued fees. If the real wallet is short of this, the
  // shortfall is the number that matters, and it should be checked often.
  const owedToUsers = rows
    .filter((b: any) => b.wallet_address !== PLATFORM_LEDGER_ACCOUNT)
    .reduce((sum: number, b: any) => sum + Number(b.amount), 0);
  const platformFees = Number(
    rows.find((b: any) => b.wallet_address === PLATFORM_LEDGER_ACCOUNT)?.amount ?? 0
  );

  return NextResponse.json({
    withdrawals: queue.data ?? [],
    owedToUsersEth: owedToUsers,
    platformFeesEth: platformFees,
    custodyRequiredEth: owedToUsers + platformFees,
  });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, id, action, txHash, note } = body ?? {};

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!Number.isFinite(Number(id))) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  if (action === "reject") {
    const { error } = await probetsDb.rpc("reject_probets_withdrawal", {
      p_id: Number(id),
      p_admin: wallet,
      p_note: String(note ?? "").slice(0, 500) || "rejected",
    });
    if (error) return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  if (action === "paid") {
    if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return NextResponse.json({ error: "Record the transaction hash of the payout." }, { status: 400 });
    }
    // Only a pending request can be marked paid — otherwise a double-click
    // could overwrite the hash of a payout already made, losing the record of
    // it. The balance was debited at request time, so nothing moves here.
    const { data, error } = await probetsDb
      .from("probets_withdrawals")
      .update({ status: "paid", tx_hash: txHash, resolved_at: new Date().toISOString(), resolved_by: wallet })
      .eq("id", Number(id))
      .eq("status", "pending")
      .select("id");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data?.length) return NextResponse.json({ error: "That request is no longer pending." }, { status: 409 });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
