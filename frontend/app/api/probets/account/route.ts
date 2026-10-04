// One wallet's balance, bets and withdrawal requests.
//
// No signature required to READ. A custodial balance here is the analogue of
// an on-chain balance, which is public by nature, and demanding a wallet
// signature just to look at a page would be friction with nothing behind it.
// Every route that MOVES the balance does demand one.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { probetsDb } from "@/lib/probets/db";
import { AccountView } from "@/lib/probets/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  if (!isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });

  const [balanceRes, betsRes, withdrawalsRes] = await Promise.all([
    probetsDb
      .from("probets_balances")
      .select("amount")
      .ilike("wallet_address", wallet)
      .eq("asset", "USD")
      .maybeSingle(),
    probetsDb
      .from("probets_bets")
      .select(
        `id, market_id, stake_usd, token_symbol, token_amount, status, payout_usd, fee_usd, placed_at, settled_at,
         probets_outcomes ( label ),
         probets_markets ( question )`
      )
      .ilike("wallet_address", wallet)
      .order("placed_at", { ascending: false })
      .limit(100),
    probetsDb
      .from("probets_withdrawals")
      .select("id, amount_usd, payout_asset, payout_address, status, tx_hash, note, requested_at")
      .ilike("wallet_address", wallet)
      .order("requested_at", { ascending: false })
      .limit(50),
  ]);

  const first = (v: any) => (Array.isArray(v) ? v[0] : v);

  const view: AccountView = {
    wallet,
    balanceUsd: Number(balanceRes.data?.amount ?? 0),
    bets: (betsRes.data ?? []).map((b: any) => ({
      id: b.id,
      marketId: b.market_id,
      question: first(b.probets_markets)?.question ?? "",
      outcomeLabel: first(b.probets_outcomes)?.label ?? "",
      stakeUsd: Number(b.stake_usd),
      tokenSymbol: b.token_symbol,
      tokenAmount: Number(b.token_amount),
      status: b.status,
      payoutUsd: b.payout_usd === null ? null : Number(b.payout_usd),
      feeUsd: b.fee_usd === null ? null : Number(b.fee_usd),
      placedAt: b.placed_at,
      settledAt: b.settled_at,
    })),
    withdrawals: (withdrawalsRes.data ?? []).map((w: any) => ({
      id: w.id,
      amountUsd: Number(w.amount_usd),
      payoutAsset: w.payout_asset,
      payoutAddress: w.payout_address,
      status: w.status,
      txHash: w.tx_hash,
      note: w.note,
      requestedAt: w.requested_at,
    })),
  };

  return NextResponse.json(view);
}
