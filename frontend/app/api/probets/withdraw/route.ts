// Request a payout.
//
// This queues a request; it does not send anything. Nothing in this codebase
// holds a key that can move the custodial wallet, and it should stay that
// way — an API route that can drain the float is exactly the thing an
// attacker is looking for. An operator makes the transfer and records it.
//
// The balance is debited the moment the request is made, so the same dollars
// cannot be both queued for payout and staked on a game while the payout is
// pending. Rejecting a request credits them back through the ledger.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { probetsDb } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";

const MIN_WITHDRAWAL_USD = 10;
const PAYOUT_ASSETS = new Set(["ETH", "USDG"]);

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, amountUsd, payoutAsset, payoutAddress } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!payoutAddress || !isAddress(payoutAddress)) {
    return NextResponse.json({ error: "Invalid payout address" }, { status: 400 });
  }
  if (!PAYOUT_ASSETS.has(payoutAsset)) {
    return NextResponse.json({ error: "Payouts are made in ETH or USDG." }, { status: 400 });
  }

  const amount = Number(amountUsd);
  if (!Number.isFinite(amount) || amount < MIN_WITHDRAWAL_USD) {
    return NextResponse.json({ error: `Minimum withdrawal is $${MIN_WITHDRAWAL_USD}.` }, { status: 400 });
  }

  const ok = await verifyProbetsSignature(
    wallet,
    { kind: "withdraw", amountUsd: String(amountUsd), payoutAsset, payoutAddress },
    Number(timestamp),
    signature
  );
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this withdrawal" }, { status: 403 });

  // Deliberately NOT behind the operator allowlist that betting and deposits
  // sit behind. Whoever holds a balance must always be able to get it out —
  // a wallet removed from the allowlist, or one that got in before the gate
  // existed, would otherwise have its money trapped. Restricting who can put
  // money in is a product decision; restricting who can take it out is not.

  const { data, error } = await probetsDb.rpc("request_probets_withdrawal", {
    p_wallet: wallet,
    p_amount_usd: Math.round(amount * 100) / 100,
    p_payout_asset: payoutAsset,
    p_payout_address: payoutAddress,
  });

  if (error) {
    return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
  }

  return NextResponse.json({ withdrawalId: data });
}
