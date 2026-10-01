// Place a bet.
//
// Three things have to be true before money moves, and all three are checked
// here rather than in the browser: the wallet signed for THIS market, outcome
// and ETH amount; the boost was decided on the server from what the wallet
// really holds; and the debit and the bet row happen together or not at all
// (place_probets_bet).
//
// The stake is ETH from the player's PROBETS balance — the unit the pool, the
// odds and the payout are kept in.
import { NextRequest, NextResponse } from "next/server";
import { isAddress, createPublicClient, http, formatUnits, parseAbi } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { probetsDb } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { quoteToken, isRefusal } from "@/lib/probets/pricing";
import { isProbetsAllowedWallet, PROBETS_CLOSED_MESSAGE } from "@/lib/probets/access";
import { boostTokenAddresses, BOOST_MULTIPLIER } from "@/lib/probets/rules";
import { roundEth } from "@/lib/probets/odds";

const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

/** Small enough to keep the pool meaningful, large enough not to be a wall of
 *  dust bets that make the odds unreadable. A dollar rule, checked at the
 *  current ETH price. */
const MIN_STAKE_USD = 1;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, marketId, outcomeId, stakeEth } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });

  const stake = roundEth(Number(stakeEth));
  if (!Number.isFinite(stake) || stake <= 0) {
    return NextResponse.json({ error: "Invalid stake" }, { status: 400 });
  }

  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  // Balances carry no chain: testnet ETH credited here would be paid out as
  // real ETH. PROBETS takes money on mainnet only.
  if (chain.isTestnet) return NextResponse.json({ error: "PROBETS runs on mainnet only." }, { status: 400 });

  const ok = await verifyProbetsSignature(
    wallet,
    { kind: "bet", marketId: Number(marketId), outcomeId: Number(outcomeId), stakeEth: String(stakeEth) },
    Number(timestamp),
    signature
  );
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this bet" }, { status: 403 });

  if (!isProbetsAllowedWallet(wallet)) {
    return NextResponse.json({ error: PROBETS_CLOSED_MESSAGE }, { status: 403 });
  }

  // The ETH price is needed for the two dollar rules — the minimum and the
  // boost — and never for the stake itself, which is ETH.
  const eth = await quoteToken(chain, chain.wethAddress);
  if (isRefusal(eth)) return NextResponse.json({ error: eth.reason }, { status: 400 });
  const stakeUsd = stake * eth.priceUsd;
  if (stakeUsd < MIN_STAKE_USD) {
    return NextResponse.json({ error: `Minimum stake is $${MIN_STAKE_USD} worth of ETH.` }, { status: 400 });
  }

  // --- boost holdings, read on-chain and sent to the SQL function ----------
  // The wallet's combined holdings of the boost tokens are valued on the
  // server. On any RPC or price failure, holdings = 0 and the bet stays at
  // ordinary weight — never block the bet. The boost weight is computed in
  // SQL from holdings and open bets' already-used cover.
  let holdingsUsd = 0;
  const boostTokens = boostTokenAddresses();
  if (boostTokens.length) {
    try {
      const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });
      for (const token of boostTokens) {
        const [held, decimals] = await Promise.all([
          client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "balanceOf", args: [wallet as `0x${string}`] }) as Promise<bigint>,
          client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "decimals" }) as Promise<number>,
        ]);
        if (held === 0n) continue;
        const quote = await quoteToken(chain, token);
        if (isRefusal(quote)) continue;
        holdingsUsd += Number(formatUnits(held, decimals)) * quote.priceUsd;
      }
    } catch {
      holdingsUsd = 0;
    }
  }
  const boostHoldingsEth = holdingsUsd > 0 ? roundEth(holdingsUsd / eth.priceUsd) : 0;

  const { data, error } = await probetsDb.rpc("place_probets_bet", {
    p_wallet: wallet,
    p_market_id: Number(marketId),
    p_outcome_id: Number(outcomeId),
    p_stake_eth: stake,
    p_boost_holdings_eth: boostHoldingsEth,
    p_boost_multiplier: BOOST_MULTIPLIER,
  });

  if (error) {
    // Closed markets, wrong outcomes and overdrafts are the user's business to
    // see, not a generic 500.
    return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
  }

  return NextResponse.json({ betId: data.bet_id, stakeEth: stake, weightMultiplier: Number(data.weight_multiplier) });
}
