// lib/ownTrades.ts — a trade the connected wallet just made, shown in the token's trades list (and its holding in
// the holders list) the moment the receipt confirms, instead of a minute or so later when the indexer writes it.
//
// The trade row is built from the receipt's own events the same way the indexer builds its swaps row (V2:
// swapRow in indexer/src/v2/rows.ts, then the page's own mapV2Swap; V1: the pool Swap matched to the fee router's
// SwapExecuted, as in indexer/src/indexer.ts). It is dropped as soon as the trades query returns a swap from the
// same transaction, so a trade is never listed twice. Pure functions only, so they can be tested with fixtures.
import { formatEther, parseAbi, parseEventLogs, zeroAddress, type Abi, type Log } from "viem";
import type { TradeRow } from "../hooks/useTradesHistory";
import type { HolderRow } from "../hooks/useTokenHolders";
import { compareTradesDesc } from "./chainOrder";
import { mapV2Swap, type V2SwapDbRow } from "./v2/tokenPage";

type ReceiptLike = { transactionHash: `0x${string}`; blockNumber: bigint; logs: readonly Log[] };

const lc = (s: string) => s.toLowerCase();
const abs = (x: bigint) => (x < 0n ? -x : x);

// The V3 pool's Swap and PlatformFeeRouterV2's SwapExecuted, as the indexer reads them (indexer/src/abis/events.ts).
const v1EventsAbi = parseAbi([
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "event SwapExecuted(address indexed user, address tokenIn, address tokenOut, uint256 amountIn, uint256 grossOut, uint256 feeAmount, uint256 netOut, bool multihop)",
]);

type Decoded = { eventName: string; args: Record<string, any>; logIndex: number; address: string };
const decode = (abi: Abi, logs: readonly Log[], eventName: string[]) =>
  (parseEventLogs({ abi, logs: logs as Log[], eventName: eventName as any, strict: true }) as unknown as Decoded[]).sort(
    (a, b) => a.logIndex - b.logIndex,
  );

/**
 * A V2 (Uniswap V4) buy or sell from its receipt: the PoolManager's Swap for this launch's pool (not the fee
 * escrow's buy-back), with the hook's FeeTaken and any SnipeTaxTaken for the same pool, read through mapV2Swap so
 * the row reads exactly as the indexed one will. `wallet` is the connected account that sent it. Null when the
 * receipt holds no swap of this pool.
 */
export function v2TradeFromReceipt(
  receipt: ReceiptLike,
  opts: {
    poolId: string;
    tokenIsCurrency0: boolean;
    pairCurrency: string;
    pairDecimals: number;
    poolManager: string;
    hook: string;
    escrow: string;
    weth: string;
    wallet: string;
    swapAbi: Abi | readonly unknown[];
    hookAbi: Abi | readonly unknown[];
    now?: Date;
  },
): TradeRow | null {
  const id = lc(opts.poolId);
  const swaps = decode(opts.swapAbi as Abi, receipt.logs.filter((l) => lc(l.address) === lc(opts.poolManager)), ["Swap"]).filter(
    (e) => lc(String(e.args.id)) === id && lc(String(e.args.sender)) !== lc(opts.escrow),
  );
  const swap = swaps[0];
  if (!swap) return null;
  const hookEvents = decode(opts.hookAbi as Abi, receipt.logs.filter((l) => lc(l.address) === lc(opts.hook)), ["FeeTaken", "SnipeTaxTaken"]).filter(
    (e) => lc(String(e.args.id)) === id,
  );
  const fee = hookEvents.find((e) => e.eventName === "FeeTaken");
  const snipe = hookEvents.filter((e) => e.eventName === "SnipeTaxTaken").reduce((sum, e) => sum + (e.args.tokens as bigint), 0n);

  const amount0 = swap.args.amount0 as bigint;
  const amount1 = swap.args.amount1 as bigint;
  const pairAmount = opts.tokenIsCurrency0 ? amount1 : amount0;
  const feeTotal = fee ? (fee.args.platform as bigint) + (fee.args.baseDest as bigint) + (fee.args.tax as bigint) : 0n;
  // Gross pair amount as the indexer values it (see swapRow). Its ETH value is only known here for an ETH pair; a
  // USDG or cbBTC trade's ETH value needs the indexer's price at that block, so it stays null until indexed.
  const gross = pairAmount < 0n ? abs(pairAmount) + feeTotal : abs(pairAmount);
  const pairIsEth = lc(opts.pairCurrency) === zeroAddress || lc(opts.pairCurrency) === lc(opts.weth);
  const row: V2SwapDbRow = {
    wallet: opts.wallet,
    amount0: amount0.toString(),
    amount1: amount1.toString(),
    tx_hash: receipt.transactionHash,
    timestamp: (opts.now ?? new Date()).toISOString(),
    block_number: receipt.blockNumber.toString(),
    log_index: swap.logIndex,
    is_fee_liquidation: false,
    fee_platform: fee ? String(fee.args.platform) : null,
    fee_base: fee ? String(fee.args.baseDest) : null,
    fee_tax: fee ? String(fee.args.tax) : null,
    snipe_tax_tokens: snipe > 0n ? snipe.toString() : null,
    volume_eth: pairIsEth ? Number(formatEther(gross)) : null,
  };
  return mapV2Swap(row, opts.tokenIsCurrency0, opts.pairDecimals);
}

/**
 * A V1 (Uniswap V3 through PlatformFeeRouterV2) buy or sell from its receipt: the pool Swap whose output equals
 * the router's SwapExecuted grossOut (the other pool Swap a buy can have is the router liquidating its fee), read
 * like the indexer's swaps row. Without a SwapExecuted it falls back to the first pool Swap that moved the token
 * the right way. Null when no swap of this token is found.
 */
export function v1TradeFromReceipt(
  receipt: ReceiptLike,
  opts: { token: string; weth: string; side: "buy" | "sell"; wallet: string; now?: Date },
): TradeRow | null {
  const events = decode(v1EventsAbi as unknown as Abi, receipt.logs, ["Swap", "SwapExecuted"]);
  const projectTokenIsToken0 = BigInt(opts.token) < BigInt(opts.weth);
  const swaps = events.filter((e) => e.eventName === "Swap");
  const executed = events.find((e) => e.eventName === "SwapExecuted" && lc(String(e.args.user)) === lc(opts.wallet))
    ?? events.find((e) => e.eventName === "SwapExecuted");
  const tokenDelta = (e: Decoded) => (projectTokenIsToken0 ? (e.args.amount0 as bigint) : (e.args.amount1 as bigint));
  const swap =
    (executed && swaps.find((e) => abs(e.args.amount0 as bigint) === executed.args.grossOut || abs(e.args.amount1 as bigint) === executed.args.grossOut)) ??
    swaps.find((e) => (opts.side === "buy" ? tokenDelta(e) < 0n : tokenDelta(e) > 0n));
  if (!swap) return null;
  const t = tokenDelta(swap);
  const w = projectTokenIsToken0 ? (swap.args.amount1 as bigint) : (swap.args.amount0 as bigint);
  return {
    type: t < 0n ? "buy" : "sell",
    wallet: opts.wallet,
    tokenAmount: Number(formatEther(abs(t))),
    ethAmount: Number(formatEther(abs(w))),
    txHash: receipt.transactionHash,
    timestamp: (opts.now ?? new Date()).toISOString(),
    blockNumber: receipt.blockNumber.toString(),
    logIndex: swap.logIndex,
  };
}

/**
 * The trades list with this wallet's own not-yet-indexed trades added. Only the connected wallet's trades are
 * added. A trade is dropped once the indexed list has a swap from the same transaction (the indexer keys swaps on
 * (tx_hash, log_index), and a trade sent from this page is one swap of this token per transaction, so the hash is
 * enough and stays right even if the indexer picked a different log of it). Newest first, in chain order.
 */
export function mergeOwnTrades(indexed: TradeRow[], own: TradeRow[], wallet: string | undefined): TradeRow[] {
  if (!wallet || own.length === 0) return indexed;
  const indexedTx = new Set(indexed.filter((t) => t.type !== "burn").map((t) => lc(t.txHash)));
  const seen = new Set<string>();
  const extra = own.filter((t) => {
    const k = lc(t.txHash);
    if (lc(t.wallet) !== lc(wallet) || indexedTx.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return extra.length === 0 ? indexed : [...extra, ...indexed].sort(compareTradesDesc);
}

/** The connected wallet's balance read from the chain right after its own trade. */
export type OwnHolding = { wallet: string; amount: number; at: number };
/** How long a holding read after a trade may stand in for the indexed one (the indexer is normally ~1–2 min behind). */
export const OWN_HOLDING_TTL_MS = 10 * 60_000;

/**
 * The holders list with the connected wallet's own balance as read from the chain after its trade, re-ranked and
 * cut to `limit`. Stops applying once the indexed list agrees (the wallet's indexed amount matches, or it is absent
 * and the read balance is zero) or after OWN_HOLDING_TTL_MS, so the indexed figures take over by themselves.
 */
export function patchOwnHolding(
  holders: HolderRow[],
  own: OwnHolding | undefined,
  wallet: string | undefined,
  limit: number,
  totalSupply: number,
  nowMs = Date.now(),
): HolderRow[] {
  if (!own || !wallet || lc(own.wallet) !== lc(wallet) || nowMs - own.at > OWN_HOLDING_TTL_MS) return holders;
  const i = holders.findIndex((h) => lc(h.address) === lc(wallet));
  const indexedAmount = i >= 0 ? holders[i].amount : 0;
  // Float amounts from both sides: equal to within a millionth of a token counts as caught up.
  if (Math.abs(indexedAmount - own.amount) < 1e-6) return holders;
  const rest = holders.filter((_, j) => j !== i);
  if (own.amount <= 0) return rest;
  const mine: HolderRow = { address: i >= 0 ? holders[i].address : own.wallet, amount: own.amount, percentage: (own.amount / totalSupply) * 100 };
  const ranked = [...rest, mine].sort((a, b) => b.amount - a.amount);
  // A wallet that now ranks below the last indexed place simply falls off the list.
  return ranked.slice(0, limit);
}
