// Credit a deposit by reading the chain, not by believing the browser.
//
// The user sends ETH, USDG or a launched token to the custodial wallet and
// hands us the transaction hash. We fetch the receipt ourselves, find the
// transfers that actually landed in that wallet, price them server-side, and
// credit the ledger once per (tx_hash, log_index) — the same idempotency key
// the indexer uses everywhere else in this repo, so re-submitting a hash can
// never pay twice.
//
// The two ways this could have been got wrong, and are not:
//   - Crediting on one confirmation. A reorg would then leave a balance with
//     nothing behind it, so MIN_CONFIRMATIONS blocks must have been built on
//     top before the money is real.
//   - Crediting the whole transaction value. A transaction can contain
//     several transfers; only the ones whose recipient is the custodial
//     wallet AND whose sender is the depositor are credited.
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, isAddress, formatUnits, formatEther, parseAbi, decodeEventLog } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { probetsDb, custodialAddress } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { valueInUsd, isRefusal } from "@/lib/probets/pricing";
import { isProbetsAllowedWallet, PROBETS_CLOSED_MESSAGE } from "@/lib/probets/access";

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

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, txHash } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Invalid transaction hash" }, { status: 400 });
  }

  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const custodial = custodialAddress();
  if (!custodial) {
    return NextResponse.json(
      { error: "Deposits are turned off — no custodial wallet is configured." },
      { status: 503 }
    );
  }

  const ok = await verifyProbetsSignature(wallet, { kind: "deposit", txHash }, Number(timestamp), signature);
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this deposit" }, { status: 403 });

  // Checked before the wallet is read, not after: someone outside the
  // allowlist should be turned away before their funds are anywhere near
  // being credited to an account they cannot use.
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

  const credits: { asset: string; symbol: string; amount: number; usd: number; logIndex: number }[] = [];
  const skipped: string[] = [];

  // 1. Native value sent straight to the custodial wallet.
  if (tx.to && tx.to.toLowerCase() === custodial.toLowerCase() && tx.value > 0n) {
    const amount = Number(formatEther(tx.value));
    const valued = await valueInUsd(chain, chain.wethAddress, amount);
    if (isRefusal(valued)) skipped.push(valued.reason);
    else credits.push({
      asset: chain.wethAddress.toLowerCase(),
      symbol: chain.nativeCurrencyLabel,
      amount,
      usd: valued.usd,
      logIndex: NATIVE_LOG_INDEX,
    });
  }

  // 2. ERC-20 transfers into the custodial wallet, from this wallet.
  for (const log of receipt.logs) {
    let decoded;
    try {
      decoded = decodeEventLog({ abi: ERC20_ABI, data: log.data, topics: log.topics });
    } catch {
      continue; // not a Transfer, or not one we can read
    }
    if (decoded.eventName !== "Transfer") continue;

    const args = decoded.args as unknown as { from: string; to: string; value: bigint };
    if (args.to.toLowerCase() !== custodial.toLowerCase()) continue;
    if (args.from.toLowerCase() !== wallet.toLowerCase()) continue;
    if (args.value === 0n) continue;

    const token = log.address.toLowerCase();
    let decimals = 18;
    let symbol: string | null = null;
    try {
      [decimals, symbol] = await Promise.all([
        client.readContract({ address: log.address, abi: ERC20_ABI, functionName: "decimals" }) as Promise<number>,
        client.readContract({ address: log.address, abi: ERC20_ABI, functionName: "symbol" }) as Promise<string>,
      ]);
    } catch {
      // A token that won't answer decimals() cannot be valued safely — the
      // amount would be off by orders of magnitude either way.
      skipped.push(`A token at ${token} didn't report its decimals, so it wasn't credited.`);
      continue;
    }

    const amount = Number(formatUnits(args.value, decimals));
    const valued = await valueInUsd(chain, token, amount);
    if (isRefusal(valued)) {
      skipped.push(valued.reason);
      continue;
    }
    credits.push({
      asset: token,
      symbol: symbol ?? "token",
      amount,
      usd: valued.usd,
      logIndex: Number(log.logIndex),
    });
  }

  if (credits.length === 0) {
    return NextResponse.json(
      {
        error:
          skipped[0] ??
          "Nothing in that transaction was sent to the PROBETS wallet from this address.",
      },
      { status: 400 }
    );
  }

  let creditedUsd = 0;
  const alreadySeen: number[] = [];
  for (const c of credits) {
    const usd = Math.round(c.usd * 100) / 100;
    const { data: applied, error } = await probetsDb.rpc("apply_probets_ledger", {
      p_wallet: wallet,
      p_asset: "USD",
      p_delta: usd,
      p_kind: "deposit",
      p_bet_id: null,
      p_tx_hash: txHash.toLowerCase(),
      p_log_index: c.logIndex,
      p_note: `${c.amount} ${c.symbol} at $${c.usd / c.amount}`,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (applied) creditedUsd += usd;
    else alreadySeen.push(c.logIndex);
  }

  return NextResponse.json({
    creditedUsd,
    alreadyCredited: alreadySeen.length > 0 && creditedUsd === 0,
    skipped,
  });
}
