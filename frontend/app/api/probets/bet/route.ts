// Place a bet.
//
// Three things have to be true before money moves, and all three are checked
// here rather than in the browser: the wallet signed for THIS market, outcome
// and amount; the dollar value of the stake was computed on the server; and
// the debit and the bet row happen together or not at all (place_probets_bet).
//
// The stake is entered in a token but settled in dollars. The token is priced
// once, at bet time, and that figure is frozen on the row — a token moving
// between kickoff and the final whistle must not change what the bet was
// worth when it was struck.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getChainConfigByChainId } from "@/config/chains";
import { probetsDb } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { quoteToken, isRefusal } from "@/lib/probets/pricing";
import { isProbetsAllowedWallet, PROBETS_CLOSED_MESSAGE } from "@/lib/probets/access";

/** Small enough to keep the pool meaningful, large enough not to be a wall of
 *  dust bets that make the odds unreadable. */
const MIN_STAKE_USD = 1;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, marketId, outcomeId, tokenAddress, tokenAmount } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!tokenAddress || !isAddress(tokenAddress)) return NextResponse.json({ error: "Invalid token" }, { status: 400 });

  const amount = Number(tokenAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
  }

  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const ok = await verifyProbetsSignature(
    wallet,
    { kind: "bet", marketId: Number(marketId), outcomeId: Number(outcomeId), tokenAddress, tokenAmount: String(tokenAmount) },
    Number(timestamp),
    signature
  );
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this bet" }, { status: 403 });

  // The signature proves it is really this wallet; this proves the wallet is
  // allowed here at all while PROBETS is operator-only.
  if (!isProbetsAllowedWallet(wallet)) {
    return NextResponse.json({ error: PROBETS_CLOSED_MESSAGE }, { status: 403 });
  }

  // Priced here, never taken from the request. A client-supplied price is a
  // client-supplied balance.
  const quote = await quoteToken(chain, tokenAddress);
  if (isRefusal(quote)) return NextResponse.json({ error: quote.reason }, { status: 400 });

  const stakeUsd = amount * quote.priceUsd;
  if (!Number.isFinite(stakeUsd) || stakeUsd < MIN_STAKE_USD) {
    return NextResponse.json({ error: `Minimum stake is $${MIN_STAKE_USD}.` }, { status: 400 });
  }

  // Rounded to cents before it touches the ledger: dollars are the unit of
  // account, and a stake carrying fifteen decimal places would make every
  // downstream total impossible to reconcile by eye.
  const stakeRounded = Math.round(stakeUsd * 100) / 100;

  const { data, error } = await probetsDb.rpc("place_probets_bet", {
    p_wallet: wallet,
    p_market_id: Number(marketId),
    p_outcome_id: Number(outcomeId),
    p_stake_usd: stakeRounded,
    p_token_address: quote.address,
    p_token_symbol: quote.symbol,
    p_token_amount: amount,
    p_token_usd_price: quote.priceUsd,
  });

  if (error) {
    // The function raises for closed markets, wrong outcomes and overdrafts,
    // all of which are the user's business to see, not a generic 500.
    const message = error.message.replace(/^.*probets: /, "");
    return NextResponse.json({ error: message }, { status: 400 });
  }

  return NextResponse.json({ betId: data, stakeUsd: stakeRounded, priceUsd: quote.priceUsd });
}
