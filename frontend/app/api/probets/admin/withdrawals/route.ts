// The payout queue.
//
// GET lists what is owed. POST records what an operator did about it —
// either "I sent this, here is the hash" or "I rejected this", which puts
// the money back in the user's balance through the ledger rather than by
// editing a number.
//
// Marking a request paid does NOT move funds. The transfer happens from the
// custodial wallet by hand; this only records it — and checks the chain first:
// the transaction must be a successful one from the PROBETS wallet that paid
// exactly the requested amount to the requested address. Nothing in the app can
// send from that wallet, which is the point.
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb, custodialAddress } from "@/lib/probets/db";
import { toGwei, transfersOf } from "@/lib/probets/proof";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  const signature = req.nextUrl.searchParams.get("signature") ?? "";
  const timestamp = Number(req.nextUrl.searchParams.get("timestamp") ?? 0);
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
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
  // Whole gwei, so a balanced book never reads as a float-sized shortfall.
  const custodyRequiredEth = Number(toGwei(owedToUsersEth) + toGwei(platformFeesEth) + toGwei(openStakesEth) + toGwei(pendingWithdrawalsEth)) / 1e9;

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
  const { wallet, signature, timestamp, id, action, txHash, note, chainId } = body ?? {};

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

    const chain = getChainConfigByChainId(Number(chainId));
    if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });
    if (chain.isTestnet) return NextResponse.json({ error: "PROBETS runs on mainnet only." }, { status: 400 });
    const custodial = custodialAddress();
    if (!custodial) return NextResponse.json({ error: "No PROBETS wallet configured." }, { status: 503 });

    const { data: w, error: wError } = await probetsDb
      .from("probets_withdrawals")
      .select("amount_eth, payout_address, status")
      .eq("id", Number(id))
      .maybeSingle();
    if (wError) return NextResponse.json({ error: wError.message }, { status: 500 });
    if (!w) return NextResponse.json({ error: "That request doesn't exist." }, { status: 404 });
    if (w.status !== "pending") return NextResponse.json({ error: "That request is no longer pending." }, { status: 409 });

    // On-chain proof. Without it, any 66-character string would close a
    // request and the player would never be paid.
    const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });
    let receipt, tx;
    try {
      [receipt, tx] = await Promise.all([
        client.getTransactionReceipt({ hash: txHash as `0x${string}` }),
        client.getTransaction({ hash: txHash as `0x${string}` }),
      ]);
    } catch {
      return NextResponse.json({ error: "That transaction isn't on this chain yet." }, { status: 400 });
    }
    if (!receipt || !tx) return NextResponse.json({ error: "That transaction isn't on this chain yet." }, { status: 400 });
    if (receipt.status !== "success") return NextResponse.json({ error: "That transaction failed on-chain." }, { status: 400 });
    if (tx.from?.toLowerCase() !== custodial.toLowerCase()) {
      return NextResponse.json({ error: "That transaction was not sent from the PROBETS wallet." }, { status: 400 });
    }

    // Paid in whole gwei: native ETH sent straight to the payout address, or a
    // WETH transfer from custody to it.
    const owedGwei = toGwei(Number(w.amount_eth));
    const payout = String(w.payout_address).toLowerCase();
    const paidNative = tx.to?.toLowerCase() === payout && (tx.value ?? 0n) / 1_000_000_000n === owedGwei;
    const paidWeth = !paidNative && transfersOf(receipt.logs ?? [], chain.wethAddress).some(
      (t) => t.from === custodial.toLowerCase() && t.to === payout && t.value / 1_000_000_000n === owedGwei
    );
    if (!paidNative && !paidWeth) {
      return NextResponse.json(
        { error: `That transaction didn't pay ${Number(w.amount_eth)} ETH to ${w.payout_address} from the PROBETS wallet.` },
        { status: 400 }
      );
    }

    // Only a pending request can be marked paid — otherwise a double-click
    // could overwrite the hash of a payout already made, losing the record of
    // it. The balance was debited at request time, so nothing moves here.
    const { data, error } = await probetsDb
      .from("probets_withdrawals")
      .update({ status: "paid", tx_hash: txHash.toLowerCase(), resolved_at: new Date().toISOString(), resolved_by: wallet })
      .eq("id", Number(id))
      .eq("status", "pending")
      .select("id");
    if (error) {
      // probets_withdrawals_paid_tx_idx: one payout transaction closes one request.
      if (error.code === "23505") {
        return NextResponse.json({ error: "That transaction already paid another withdrawal." }, { status: 400 });
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!data?.length) return NextResponse.json({ error: "That request is no longer pending." }, { status: 409 });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
