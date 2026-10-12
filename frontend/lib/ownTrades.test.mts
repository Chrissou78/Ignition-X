// Run: npx tsx lib/ownTrades.test.mts
// No frontend test framework in this repo, so this is a standalone script. Receipts are fixtures encoded with the
// real event ABIs; the V2 trade is checked against the page's own mapV2Swap of the indexer's row for the same swap
// (launch A of the preview fixture), so the overlay reads exactly like the row that replaces it.
import { encodeAbiParameters, encodeEventTopics, getAddress, parseAbi, parseEther, type Abi, type Log } from "viem";
import { v2Abis } from "../config/v2.generated.js";
import { PREVIEW_LAUNCH_A, PREVIEW_SWAPS_A } from "./v2/previewFixture.js";
import { mapV2Swap } from "./v2/tokenPage.js";
import { mergeOwnTrades, patchOwnHolding, v1TradeFromReceipt, v2TradeFromReceipt, OWN_HOLDING_TTL_MS } from "./ownTrades.js";
import type { TradeRow } from "../hooks/useTradesHistory.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const near = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && Math.abs(a - b) <= Math.abs(b) * 1e-12;

function eventLog(abi: Abi, address: string, eventName: string, args: Record<string, unknown>, logIndex: number, tx: `0x${string}`): Log {
  const ev = (abi as any[]).find((x) => x.type === "event" && x.name === eventName);
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as any);
  const nonIndexed = ev.inputs.filter((i: any) => !i.indexed);
  const data = encodeAbiParameters(nonIndexed, nonIndexed.map((i: any) => args[i.name]));
  return { address, topics, data, logIndex, blockNumber: 1n, transactionHash: tx, transactionIndex: 0, blockHash: "0x" + "00".repeat(32), removed: false } as unknown as Log;
}

const PM = getAddress("0x0000000000000000000000000000000000000a11");
const HOOK = getAddress("0x0000000000000000000000000000000000000b22");
const ESCROW = getAddress("0x0000000000000000000000000000000000000c33");
const ROUTER = getAddress("0x0000000000000000000000000000000000000d44");
const WETH = getAddress("0x4200000000000000000000000000000000000006");
const ME = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
const OTHER = getAddress("0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc");
const swapAbi = v2Abis.poolManagerSwapEvent as unknown as Abi;
const hookAbi = v2Abis.hook as unknown as Abi;
const row = PREVIEW_LAUNCH_A;
const v2opts = {
  poolId: row.pool_id!, tokenIsCurrency0: !!row.token_is_currency0, pairCurrency: row.pair_currency!, pairDecimals: row.pair_decimals!,
  poolManager: PM, hook: HOOK, escrow: ESCROW, weth: WETH, wallet: ME, swapAbi, hookAbi, now: new Date("2026-10-12T10:00:00Z"),
};

console.log("\nV2 buy: same figures as the indexed row");
{
  const db = PREVIEW_SWAPS_A[0]; // the creator's first buy: fee 0.0002 ETH, no snipe tax
  const tx = db.tx_hash as `0x${string}`;
  const logs = [
    eventLog(hookAbi, HOOK, "FeeTaken", { id: row.pool_id, platform: BigInt(db.fee_platform!), baseDest: BigInt(db.fee_base!), tax: BigInt(db.fee_tax!) }, 8, tx),
    eventLog(swapAbi, PM, "Swap", { id: row.pool_id, sender: ROUTER, amount0: BigInt(db.amount0), amount1: BigInt(db.amount1), sqrtPriceX96: 1n, liquidity: 1n, tick: 0, fee: 0 }, 10, tx),
  ];
  const t = v2TradeFromReceipt({ transactionHash: tx, blockNumber: BigInt(db.block_number!), logs }, v2opts)!;
  const want = mapV2Swap(db, !!row.token_is_currency0, row.pair_decimals!)!;
  check("a trade", t !== null);
  check("buy", t.type === "buy" && want.type === "buy");
  check("token amount", near(t.tokenAmount, want.tokenAmount), `${t.tokenAmount} vs ${want.tokenAmount}`);
  check("pair amount (fee included)", near(t.pairAmount, want.pairAmount), `${t.pairAmount} vs ${want.pairAmount}`);
  check("ETH value (ETH pair)", near(t.ethAmount, want.ethAmount), `${t.ethAmount} vs ${want.ethAmount}`);
  check("tx hash, block, log index of the Swap", t.txHash === tx && t.blockNumber === db.block_number && t.logIndex === 10);
  check("wallet is the sender", t.wallet === ME);
}

console.log("\nV2 sniped buy, with the escrow's buy-back in the same tx");
{
  const db = PREVIEW_SWAPS_A[2];
  const tx = db.tx_hash as `0x${string}`;
  const logs = [
    eventLog(hookAbi, HOOK, "FeeTaken", { id: row.pool_id, platform: BigInt(db.fee_platform!), baseDest: BigInt(db.fee_base!), tax: BigInt(db.fee_tax!) }, 1, tx),
    eventLog(swapAbi, PM, "Swap", { id: row.pool_id, sender: ROUTER, amount0: BigInt(db.amount0), amount1: BigInt(db.amount1), sqrtPriceX96: 1n, liquidity: 1n, tick: 0, fee: 0 }, 2, tx),
    eventLog(hookAbi, HOOK, "SnipeTaxTaken", { id: row.pool_id, buyer: ROUTER, tokens: BigInt(db.snipe_tax_tokens!) }, 3, tx),
    eventLog(swapAbi, PM, "Swap", { id: row.pool_id, sender: ESCROW, amount0: -5n, amount1: 7n, sqrtPriceX96: 1n, liquidity: 1n, tick: 0, fee: 0 }, 4, tx),
    // Another pool's swap in the same tx is not this trade.
    eventLog(swapAbi, PM, "Swap", { id: "0x" + "11".repeat(32), sender: ROUTER, amount0: -1n, amount1: 1n, sqrtPriceX96: 1n, liquidity: 1n, tick: 0, fee: 0 }, 5, tx),
  ];
  const t = v2TradeFromReceipt({ transactionHash: tx, blockNumber: BigInt(db.block_number!), logs }, v2opts)!;
  const want = mapV2Swap(db, !!row.token_is_currency0, row.pair_decimals!)!;
  check("the trader's swap, not the buy-back", t.logIndex === 2);
  check("snipe tax taken off the tokens", near(t.tokenAmount, want.tokenAmount) && near(t.snipeTaxTokens, want.snipeTaxTokens), `${t.tokenAmount} vs ${want.tokenAmount}`);
}

console.log("\nV2 sell, and a non-ETH pair has no ETH value until indexed");
{
  const db = PREVIEW_SWAPS_A[4];
  const tx = db.tx_hash as `0x${string}`;
  const logs = [
    eventLog(swapAbi, PM, "Swap", { id: row.pool_id, sender: ROUTER, amount0: BigInt(db.amount0), amount1: BigInt(db.amount1), sqrtPriceX96: 1n, liquidity: 1n, tick: 0, fee: 0 }, 0, tx),
    eventLog(hookAbi, HOOK, "FeeTaken", { id: row.pool_id, platform: BigInt(db.fee_platform!), baseDest: BigInt(db.fee_base!), tax: BigInt(db.fee_tax!) }, 1, tx),
  ];
  const t = v2TradeFromReceipt({ transactionHash: tx, blockNumber: 1n, logs }, v2opts)!;
  const want = mapV2Swap(db, !!row.token_is_currency0, row.pair_decimals!)!;
  check("sell", t.type === "sell");
  check("pair received, fee taken", near(t.pairAmount, want.pairAmount), `${t.pairAmount} vs ${want.pairAmount}`);
  const usdg = v2TradeFromReceipt({ transactionHash: tx, blockNumber: 1n, logs }, { ...v2opts, pairCurrency: "0x00000000000000000000000000000000000000ee" })!;
  check("USDG-style pair: ethAmount null", usdg.ethAmount === null);
  check("no swap of this pool: null", v2TradeFromReceipt({ transactionHash: tx, blockNumber: 1n, logs: [] }, v2opts) === null);
}

console.log("\nV1 buy: the pool Swap matching SwapExecuted.grossOut, not the fee liquidation");
{
  const v1Abi = parseAbi([
    "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
    "event SwapExecuted(address indexed user, address tokenIn, address tokenOut, uint256 amountIn, uint256 grossOut, uint256 feeAmount, uint256 netOut, bool multihop)",
  ]) as unknown as Abi;
  const TOKEN = getAddress("0x00000000000000000000000000000000000000f1"); // below WETH: token0
  const POOL = getAddress("0x00000000000000000000000000000000000000f2");
  const tx = ("0x" + "ab".repeat(32)) as `0x${string}`;
  const gross = parseEther("1000");
  const fee = parseEther("10");
  const logs = [
    eventLog(v1Abi, POOL, "Swap", { sender: ROUTER, recipient: ROUTER, amount0: -gross, amount1: parseEther("0.5"), sqrtPriceX96: 1n, liquidity: 1n, tick: 0 }, 3, tx),
    eventLog(v1Abi, POOL, "Swap", { sender: ROUTER, recipient: ROUTER, amount0: fee, amount1: -parseEther("0.004"), sqrtPriceX96: 1n, liquidity: 1n, tick: 0 }, 5, tx),
    eventLog(v1Abi, ROUTER, "SwapExecuted", { user: ME, tokenIn: WETH, tokenOut: TOKEN, amountIn: parseEther("0.5"), grossOut: gross, feeAmount: fee, netOut: gross - fee, multihop: false }, 7, tx),
  ];
  const t = v1TradeFromReceipt({ transactionHash: tx, blockNumber: 50n, logs }, { token: TOKEN, weth: WETH, side: "buy", wallet: ME })!;
  check("buy of 1000 tokens for 0.5 ETH", t.type === "buy" && t.tokenAmount === 1000 && t.ethAmount === 0.5);
  check("log index of the trade's Swap", t.logIndex === 3);
  const noExec = v1TradeFromReceipt({ transactionHash: tx, blockNumber: 50n, logs: logs.slice(0, 2).reverse() }, { token: TOKEN, weth: WETH, side: "sell", wallet: ME })!;
  check("without SwapExecuted: first Swap moving the token the right way", noExec.type === "sell" && noExec.logIndex === 5);
}

console.log("\nmergeOwnTrades");
{
  const t = (txHash: string, block: string, logIndex: number, wallet = ME, type: TradeRow["type"] = "buy"): TradeRow =>
    ({ type, wallet, tokenAmount: 1, ethAmount: 0.1, txHash, timestamp: "2026-10-12T10:00:00Z", blockNumber: block, logIndex });
  const indexed = [t("0x02", "200", 1, OTHER), t("0x01", "100", 1, OTHER)];
  const mine = t("0xAA", "300", 4);
  const merged = mergeOwnTrades(indexed, [mine], ME);
  check("own trade listed on top (newest block)", merged.length === 3 && merged[0] === mine);
  check("only for the wallet that made it", mergeOwnTrades(indexed, [mine], OTHER).length === 2);
  check("not without a wallet", mergeOwnTrades(indexed, [mine], undefined).length === 2);
  check("wallet match ignores case", mergeOwnTrades(indexed, [mine], ME.toLowerCase()).length === 3);
  const indexedMine = { ...mine, txHash: "0xaa", logIndex: 4, wallet: ME };
  check("dropped once indexed (hash case-insensitive)", mergeOwnTrades([indexedMine, ...indexed], [mine], ME).length === 3);
  check("dropped once indexed even if the indexer used another log of the tx", mergeOwnTrades([{ ...indexedMine, logIndex: 9 }, ...indexed], [mine], ME).length === 3);
  check("a burn in the same tx does not count as the trade", mergeOwnTrades([{ ...indexedMine, type: "burn" }, ...indexed], [mine], ME).length === 4);
  check("the same trade recorded twice is listed once", mergeOwnTrades(indexed, [mine, mine], ME).length === 3);
  check("an older own trade sorts into chain order", mergeOwnTrades(indexed, [t("0xBB", "150", 0)], ME).map((x) => x.txHash).join(",") === "0x02,0xBB,0x01");
}

console.log("\npatchOwnHolding");
{
  const H = (address: string, amount: number) => ({ address, amount, percentage: amount / 1e7 });
  const list = [H("0xA", 500), H(ME, 300), H("0xC", 100)];
  const now = 1_000_000;
  const own = { wallet: ME, amount: 700, at: now };
  const p = patchOwnHolding(list, own, ME, 3, 1e9, now);
  check("own balance replaces the indexed one and is re-ranked", p[0].address === ME && p[0].amount === 700 && p.length === 3);
  check("percentage from the supply", Math.abs(p[0].percentage - 0.00007) < 1e-12);
  check("not for another wallet", patchOwnHolding(list, own, OTHER, 3, 1e9, now) === list);
  check("stops once the indexer agrees", patchOwnHolding([H("0xA", 500), H(ME, 700)], own, ME, 3, 1e9, now)[1].amount === 700);
  check("stops after the TTL", patchOwnHolding(list, own, ME, 3, 1e9, now + OWN_HOLDING_TTL_MS + 1) === list);
  check("sold everything: removed", patchOwnHolding(list, { ...own, amount: 0 }, ME, 3, 1e9, now).every((h) => h.address !== ME));
  const fresh = patchOwnHolding([H("0xA", 500), H("0xC", 100)], { ...own, amount: 200 }, ME, 2, 1e9, now);
  check("a new holder enters the top list and the last place drops", fresh.map((h) => h.address).join(",") === `0xA,${ME}`);
  check("a small new holder stays out of a full top list", patchOwnHolding([H("0xA", 500), H("0xC", 100)], { ...own, amount: 5 }, ME, 2, 1e9, now).length === 2);
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
