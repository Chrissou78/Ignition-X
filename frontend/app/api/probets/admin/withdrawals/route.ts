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
import { verifyAdminAction, AdminAction } from "@/lib/adminAuth";
import { probetsDb } from "@/lib/probets/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const wallet = req.headers.get("x-admin-wallet") ?? "";
  const signature = req.headers.get("x-admin-signature") ?? "";
  const timestamp = Number(req.headers.get("x-admin-timestamp") ?? 0);

  if (!(await verifyAdminAction(wallet, signature, timestamp, { kind: "fee_sweep", ethAmount: "0", txHash: "0x" + "0".repeat(64) }))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const [owedRes, queueRes] = await Promise.all([
    probetsDb.rpc("probets_custody_owed"),
    probetsDb
      .from("probets_withdrawals")
      .select("*")
      .order("requested_at", { ascending: false })
      .limit(100),
  ]);

  const owedError = owedRes.error ?? queueRes.error;
  if (owedError) return NextResponse.json({ error: owedError.message }, { status: 500 });

  const owed = owedRes.data as any;
  const owedToUsersEth = Number(owed?.owed_to_players ?? 0);
  const platformFeesEth = Number(owed?.platform_fees ?? 0);
  const openStakesEth = Number(owed?.open_stakes ?? 0);
  const pendingWithdrawalsEth = Number(owed?.pending_withdrawals ?? 0);
  const custodyRequiredEth = owedToUsersEth + platformFeesEth + openStakesEth + pendingWithdrawalsEth;

  return NextResponse.json({
    withdrawals: queueRes.data ?? [],
    owedToUsersEth,
    platformFeesEth,
    openStakesEth,
    pendingWithdrawalsEth,
    custodyRequiredEth,
  });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, id, action, txHash, note } = body ?? {};

  if (!(await verifyAdminAction(wallet, signature, timestamp, { kind: "fee_sweep", ethAmount: "0", txHash: "0x" + "0".repeat(64) }))) {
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
