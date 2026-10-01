// Record a deposit by reading the chain, not by believing the browser.
//
// The user sends ETH, WETH, USDG or a launched token to the PROBETS wallet and
// hands us the transaction hash. We fetch the receipt ourselves, find the
// transfers that actually landed in that wallet from this depositor, and
// record each once per (tx_hash, log_index).
//
// ETH and WETH are credited at once, the exact amount received (to whole
// gwei). Every other token is recorded as pending_conversion and credited
// only once it has been swapped to ETH — exactly what the swap returned, never
// an estimate (see credit_probets_conversion). The token still has to be
// sellable: one we could not price or that sits in a thin pool is refused
// outright, because accepting it would strand funds nobody can convert.
import { NextRequest, NextResponse } from "next/server";
import { isAddress, createPublicClient, http, decodeEventLog, formatUnits, parseAbi } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { probetsDb, custodialAddress } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { valueInUsd, isRefusal } from "@/lib/probets/pricing";
import { isProbetsAllowedWallet, PROBETS_CLOSED_MESSAGE } from "@/lib/probets/access";
import { weiToEth } from "@/lib/probets/odds";

/** Deep enough that a reorg past it would be an incident, not a Tuesday. */
const MIN_CONFIRMATIONS = 5n;

const ERC20_ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);

/** Native transfers produce no log, so they need a log_index that cannot
 *  collide with a real one. -1 is that slot. */
const NATIVE_LOG_INDEX = -1;

type Deposit = {
  logIndex: number;
  tokenAddress: string | null;
  symbol: string;
  amount: number;
  /** Set for ETH and WETH: credited now. Null: waits for conversion. */
  eth: number | null;
};

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, txHash } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Invalid transaction hash" }, { status: 400 });
  }

  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  // Balances carry no chain: testnet ETH credited here would be paid out as
  // real ETH. PROBETS takes money on mainnet only.
  if (chain.isTestnet) return NextResponse.json({ error: "PROBETS runs on mainnet only." }, { status: 400 });

  const custodial = custodialAddress();
  if (!custodial) {
    return NextResponse.json({ error: "Deposits are turned off — no PROBETS wallet is configured." }, { status: 503 });
  }

  const ok = await verifyProbetsSignature(wallet, { kind: "deposit", txHash }, Number(timestamp), signature);
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this deposit" }, { status: 403 });

  if (!isProbetsAllowedWallet(wallet)) {
    return NextResponse.json({ error: PROBETS_CLOSED_MESSAGE }, { status: 403 });
  }

  const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });

  let tx, receipt, head;
  try {
    [tx, receipt, head] = await Promise.all([
      client.getTransaction({ hash: txHash as `0x${string}` }),
      client.getTransactionReceipt({ hash: txHash as `0x${string}` }),
      client.getBlockNumber(),
    ]);
  } catch {
    return NextResponse.json({ error: "That transaction isn't on this chain yet." }, { status: 404 });
  }

  if (receipt.status !== "success") {
    return NextResponse.json({ error: "That transaction failed on-chain." }, { status: 400 });
  }
  if (head - receipt.blockNumber < MIN_CONFIRMATIONS) {
    return NextResponse.json(
      { error: `Waiting for confirmations (${head - receipt.blockNumber} of ${MIN_CONFIRMATIONS}). Try again shortly.` },
      { status: 425 }
    );
  }
  if (tx.from.toLowerCase() !== wallet.toLowerCase()) {
    return NextResponse.json({ error: "That transaction was not sent by this wallet." }, { status: 403 });
  }

  const deposits: Deposit[] = [];
  const skipped: string[] = [];
  const weth = chain.wethAddress.toLowerCase();

  // 1. Native ETH sent straight to the PROBETS wallet.
  if (tx.to && tx.to.toLowerCase() === custodial.toLowerCase() && tx.value > 0n) {
    const eth = weiToEth(tx.value);
    if (eth > 0) {
      deposits.push({ logIndex: NATIVE_LOG_INDEX, tokenAddress: null, symbol: chain.nativeCurrencyLabel, amount: eth, eth });
    }
  }

  // 2. ERC-20 transfers into the PROBETS wallet, from this wallet.
  for (const log of receipt.logs) {
    let decoded;
    try {
      decoded = decodeEventLog({ abi: ERC20_ABI, data: log.data, topics: log.topics });
    } catch {
      continue;
    }
    if (decoded.eventName !== "Transfer") continue;

    const args = decoded.args as unknown as { from: string; to: string; value: bigint };
    if (args.to.toLowerCase() !== custodial.toLowerCase()) continue;
    if (args.from.toLowerCase() !== wallet.toLowerCase()) continue;
    if (args.value === 0n) continue;

    const token = log.address.toLowerCase();

    // WETH is ETH: credited exactly, like native.
    if (token === weth) {
      const eth = weiToEth(args.value);
      if (eth > 0) deposits.push({ logIndex: Number(log.logIndex), tokenAddress: token, symbol: "WETH", amount: eth, eth });
      continue;
    }

    let decimals = 18;
    let symbol: string | null = null;
    try {
      [decimals, symbol] = await Promise.all([
        client.readContract({ address: log.address, abi: ERC20_ABI, functionName: "decimals" }) as Promise<number>,
        client.readContract({ address: log.address, abi: ERC20_ABI, functionName: "symbol" }) as Promise<string>,
      ]);
    } catch {
      skipped.push(`A token at ${token} didn't report its decimals, so it wasn't recorded.`);
      continue;
    }

    const amount = Number(formatUnits(args.value, decimals));
    // Eligibility only: the token must be sellable. What it is credited is
    // decided by the conversion, not by this quote.
    const eligible = await valueInUsd(chain, token, amount);
    if (isRefusal(eligible)) {
      skipped.push(eligible.reason);
      continue;
    }
    deposits.push({ logIndex: Number(log.logIndex), tokenAddress: token, symbol: symbol ?? "token", amount, eth: null });
  }

  if (deposits.length === 0) {
    return NextResponse.json(
      { error: skipped[0] ?? "Nothing in that transaction was sent to the PROBETS wallet from this address." },
      { status: 400 }
    );
  }

  let creditedEth = 0;
  const pendingConversion: { symbol: string; amount: number }[] = [];
  let duplicates = 0;
  for (const d of deposits) {
    const { data: outcome, error } = await probetsDb.rpc("record_probets_deposit", {
      p_wallet: wallet,
      p_tx_hash: txHash,
      p_log_index: d.logIndex,
      p_token_address: d.tokenAddress,
      p_token_symbol: d.symbol,
      p_token_amount: d.amount,
      p_eth_amount: d.eth,
    });
    if (error) return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 500 });
    if (outcome === "credited") creditedEth += d.eth ?? 0;
    else if (outcome === "pending_conversion") pendingConversion.push({ symbol: d.symbol, amount: d.amount });
    else duplicates += 1;
  }

  return NextResponse.json({
    creditedEth,
    pendingConversion,
    alreadyRecorded: duplicates === deposits.length,
    skipped,
  });
}
