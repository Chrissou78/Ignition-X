// One wallet's ETH balance, bets, deposits and withdrawal requests.
//
// No signature required to READ: a custodial balance here is the analogue of
// an on-chain balance, which is public by nature. Every route that MOVES the
// balance does demand one.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { probetsDb } from "@/lib/probets/db";
import { AccountView } from "@/lib/probets/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  if (!isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });

  const [balanceRes, betsRes, depositsRes, withdrawalsRes] = await Promise.all([
    probetsDb
      .from("probets_balances")
      .select("amount")
      .ilike("wallet_address", wallet)
      .eq("asset", "ETH")
      .maybeSingle(),
    probetsDb
      .from("probets_bets")
      .select(
        `id, market_id, stake_eth, status, payout_eth, fee_eth, placed_at, settled_at,
         probets_outcomes ( label ),
         probets_markets ( question )`
      )
      .ilike("wallet_address", wallet)
      .order("placed_at", { ascending: false })
      .limit(100),
    probetsDb
      .from("probets_deposits")
      .select("id, token_symbol, token_amount, status, eth_credited, tx_hash, created_at")
      .ilike("wallet_address", wallet)
      .order("created_at", { ascending: false })
      .limit(50),
    probetsDb
      .from("probets_withdrawals")
      .select("id, amount_eth, payout_address, status, tx_hash, note, requested_at")
      .ilike("wallet_address", wallet)
      .order("requested_at", { ascending: false })
      .limit(50),
  ]);

  const failed = balanceRes.error ?? betsRes.error ?? depositsRes.error ?? withdrawalsRes.error;
  if (failed) return NextResponse.json({ error: failed.message }, { status: 500 });

  const first = (v: any) => (Array.isArray(v) ? v[0] : v);
  const num = (v: any) => (v === null || v === undefined ? null : Number(v));

  const view: AccountView = {
    wallet,
    balanceEth: Number(balanceRes.data?.amount ?? 0),
    bets: (betsRes.data ?? []).map((b: any) => ({
      id: b.id,
      marketId: b.market_id,
      question: first(b.probets_markets)?.question ?? "",
      outcomeLabel: first(b.probets_outcomes)?.label ?? "",
      stakeEth: Number(b.stake_eth),
      status: b.status,
      payoutEth: num(b.payout_eth),
      feeEth: num(b.fee_eth),
      placedAt: b.placed_at,
      settledAt: b.settled_at,
    })),
    deposits: (depositsRes.data ?? []).map((d: any) => ({
      id: d.id,
      tokenSymbol: d.token_symbol,
      tokenAmount: Number(d.token_amount),
      status: d.status,
      ethCredited: num(d.eth_credited),
      txHash: d.tx_hash,
      createdAt: d.created_at,
    })),
    withdrawals: (withdrawalsRes.data ?? []).map((w: any) => ({
      id: w.id,
      amountEth: Number(w.amount_eth),
      payoutAddress: w.payout_address,
      status: w.status,
      txHash: w.tx_hash,
      note: w.note,
      requestedAt: w.requested_at,
    })),
  };

  return NextResponse.json(view);
}
