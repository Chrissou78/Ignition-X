// Request a payout, in ETH, the exact amount requested.
//
// This queues a request; it does not send anything. An operator pays it from
// the PROBETS wallet and records the hash (Plan 2b automates the small ones).
// The balance is debited the moment the request is made, so the same ETH
// cannot be both queued for payout and staked while the payout is pending.
// Rejecting a request credits it back through the ledger.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getChainConfigByChainId } from "@/config/chains";
import { probetsDb } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { quoteToken, isRefusal } from "@/lib/probets/pricing";
import { roundEth } from "@/lib/probets/odds";

/** A dollar rule, checked at the current ETH price: below this the gas of
 *  sending it would be a meaningful share of the payout. */
const MIN_WITHDRAWAL_USD = 10;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, amountEth, payoutAddress } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!payoutAddress || !isAddress(payoutAddress)) {
    return NextResponse.json({ error: "Invalid payout address" }, { status: 400 });
  }
  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const amount = roundEth(Number(amountEth));
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
  }

  const ok = await verifyProbetsSignature(
    wallet,
    { kind: "withdraw", amountEth: String(amountEth), payoutAddress },
    Number(timestamp),
    signature
  );
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this withdrawal" }, { status: 403 });

  const eth = await quoteToken(chain, chain.wethAddress);
  if (isRefusal(eth)) return NextResponse.json({ error: eth.reason }, { status: 400 });
  if (amount * eth.priceUsd < MIN_WITHDRAWAL_USD) {
    return NextResponse.json({ error: `Minimum withdrawal is $${MIN_WITHDRAWAL_USD} worth of ETH.` }, { status: 400 });
  }

  // Deliberately NOT behind the operator allowlist: whoever holds a balance
  // must always be able to get it out.
  const { data, error } = await probetsDb.rpc("request_probets_withdrawal", {
    p_wallet: wallet,
    p_amount_eth: amount,
    p_payout_address: payoutAddress,
  });

  if (error) {
    return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
  }

  return NextResponse.json({ withdrawalId: data });
}
