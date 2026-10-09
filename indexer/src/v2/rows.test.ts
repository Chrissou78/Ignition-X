// Row building against the recorded fork scenario (see decode.test.ts): the V2 columns of the launches,
// the swap fee/snipe/wallet/volume fields, and the staking-reward, burn and whitelist rows.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Abi, Address, Hex, Log } from "viem";
import { decodeV2Logs, type V2Event } from "./decode.js";
import { v2Abis } from "./config.js";
import { blockTime, loadFixture, makeLog } from "./fixture.js";
import { burnRow, DEFAULT_TICK_SPACING, DEST, launchRow, stakingRewardRow, swapRow, tickSpacingFromPoolKey, v4PoolId, whitelistRows } from "./rows.js";

let failures = 0;
const check = (n: string, c: boolean) => { console.log(`${c ? "ok  " : "FAIL"} ${n}`); if (!c) failures++; };

const f = loadFixture();
const events = decodeV2Logs(f.logs, { pools: new Set(), stakingPools: new Map(), vaults: new Map() }, [f.chain]);
const L = (label: string) => f.launches.find((l) => l.label === label)!;
const launchEvent = (label: string) => events.find((e) => e.kind === "launched" && e.txHash === L(label).txHash)!;
const ZERO = "0x0000000000000000000000000000000000000000";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const CHAIN_DB_ID = 7;

const pairOf = (label: string) => f.pairs[L(label).pair];
const row = (label: string) => launchRow(launchEvent(label), { chainDbId: CHAIN_DB_ID, blockTime: blockTime(f, launchEvent(label).blockNumber), pair: pairOf(label), name: "Ignition X fixture " + label, symbol: "IGXFX" + label });

// ---- Launches ----
const a = row("A");
check("A: version 2, native ETH pair", a.version === 2 && a.pair_currency === ZERO && a.pair_symbol === "ETH" && a.pair_decimals === 18);
check("A: creator tax 100 bps, base dest Stakers (0), tax dest Creator (1)", a.creator_tax_bps === 100 && a.base_dest === 0 && a.tax_dest === 1);
check("A: fee_mode stakers", a.fee_mode === "stakers");
check("A: stealth_until is block time + 600 s", Date.parse(a.stealth_until) - Date.parse(a.timestamp) === 600_000 && Date.parse(a.timestamp) === L("A").launchTimestamp * 1000);
check("A: staking pool and vault from the event", a.staking_pool_address === L("A").stakingPool && a.creator_vault_address === L("A").creatorVault);
const evA = launchEvent("A").args;
check("A: range ticks and mean tick from the event", a.range_tick_lower === Number(evA.tickLower) && a.range_tick_upper === Number(evA.tickUpper) && a.oracle_mean_tick === Number(evA.meanTick));
check("A: native ETH range is V1's [46000, 206800], token is currency1", a.range_tick_lower === 46000 && a.range_tick_upper === 206800 && a.token_is_currency0 === false && a.project_token_is_token0 === false);
check("A: V4 has no pool contract or position NFT", a.pool_address === null && a.position_id === null && a.nft_token_id === null);
check("A: pool id, token, creator, tx", a.pool_id === L("A").poolId && a.token_address === L("A").token && a.creator === L("A").creator && a.tx_hash === L("A").txHash);
check("A: first buy amount and tokens out as decimal strings", a.first_buy_amount === "10000000000000000" && /^[0-9]+$/.test(a.first_buy_tokens_out) && a.first_buy_tokens_out !== "0");
check("A: tick spacing 200, chain id from the context", a.tick_spacing === 200 && a.chain_id === CHAIN_DB_ID);

const b = row("B");
check("B: pair USDG (6 decimals)", b.pair_currency === USDG && b.pair_symbol === "USDG" && b.pair_decimals === 6);
check("B: token_is_currency0 is token < USDG by address", b.token_is_currency0 === (BigInt(L("B").token) < BigInt(USDG)) && b.project_token_is_token0 === b.token_is_currency0);
check("B: base dest Creator gives fee_mode creator; no tax; no stealth", b.fee_mode === "creator" && b.creator_tax_bps === 0 && b.stealth_until === b.timestamp);
const c = row("C");
check("C: base dest Burn has no fee_mode (the table only allows stakers/creator)", c.base_dest === 2 && c.fee_mode === null);
check("C: cbBTC (8 decimals), token_is_currency0 by address", c.pair_decimals === 8 && c.token_is_currency0 === (BigInt(L("C").token) < BigInt(c.pair_currency)));

// ---- Whitelist ----
const wl = events.find((e) => e.kind === "whitelist")!;
const wlRows = whitelistRows(wl, { launchId: 1 });
const stepWallet = (label: string) => f.steps.find((s) => s.label === label)!.wallet;
check("whitelist rows: the two wallets, checksummed, for the launch", wlRows.length === 2 && wlRows.every((r) => r.launch_id === 1) && wlRows.some((r) => r.wallet === stepWallet("A.snipe.whitelisted")));
check("the launch event's own whitelist gives the same rows", JSON.stringify(whitelistRows(launchEvent("A"), { launchId: 1 })) === JSON.stringify(wlRows));
check("a launch without a whitelist has none", whitelistRows(launchEvent("B"), { launchId: 2 }).length === 0);

// ---- Swaps ----
const ids = new Map(f.launches.map((l, i) => [l.poolId, i + 1]));
const swapsOf = (e: V2Event) => events.filter((x) => x.txHash === e.txHash);
function rowFor(swap: V2Event) {
  const l = f.launches.find((x) => x.poolId === String(swap.args.id))!;
  const pair = f.pairs[l.pair];
  return swapRow(swap, swapsOf(swap), {
    chainDbId: CHAIN_DB_ID,
    launchId: ids.get(l.poolId)!,
    tokenIsCurrency0: BigInt(l.token) < BigInt(l.pair),
    txFrom: f.txs[swap.txHash].from,
    blockTime: blockTime(f, swap.blockNumber),
    pairToEth: l.pair === ZERO ? 1 : 0.25,
    pairDecimals: pair.decimals,
    creatorTaxBps: Number(launchEvent(l.label).args.creatorTaxBps),
    escrow: f.contracts.escrow,
  });
}
const swapRows = events.filter((e) => e.kind === "swap").map(rowFor);
const stepSwap = (label: string) => rowFor(events.find((e) => e.kind === "swap" && e.txHash === f.steps.find((s) => s.label === label)!.txHash)!);

const taxed = stepSwap("A.snipe.taxed");
const exempt = stepSwap("A.snipe.whitelisted");
check("snipe window: the non-whitelisted buy carries a snipe tax", taxed.snipe_tax_tokens !== null && BigInt(taxed.snipe_tax_tokens) > 0n);
check("snipe window: the whitelisted buy has none", exempt.snipe_tax_tokens === null);
check("one second after launch the tax is 66% of the event's token amount", BigInt(taxed.snipe_tax_tokens!) === (BigInt(taxed.amount1) * 6600n) / 10_000n);
check("no other swap is snipe-taxed", swapRows.filter((r) => r.snipe_tax_tokens !== null).length === 1);

const trades = swapRows.filter((r) => !r.is_fee_liquidation);
// The creator's first buy is swapped by the factory inside the launch transaction (so its sender is the
// factory, not a router), and its trader is likewise the transaction's sender.
check("every trade's wallet is the transaction's sender, never the swapper contract", trades.length === 9 && trades.every((r) => r.wallet === f.txs[r.tx_hash].from && r.wallet !== r.sender));
check("the eight routed trades were swapped by the Universal Router, the first buy by the factory", trades.filter((r) => r.sender === f.contracts.universalRouter).length === 8 && trades.filter((r) => r.sender === f.contracts.factory).length === 1);
check("V2 swap rows have no pool address or recipient", swapRows.every((r) => r.pool_address === null && r.recipient === null));
check("the hook's fee parts are recorded for every trade, and sum to the FeeTaken total", trades.every((r) => {
  const fee = events.find((e) => e.kind === "fee" && e.txHash === r.tx_hash && String(e.args.id) === r.pool_id)!;
  return BigInt(r.fee_platform!) + BigInt(r.fee_base!) + BigInt(r.fee_tax!) === (fee.args.platform as bigint) + (fee.args.baseDest as bigint) + (fee.args.tax as bigint)
    && r.fee_platform === String(fee.args.platform) && r.fee_base === String(fee.args.baseDest) && r.fee_tax === String(fee.args.tax);
}));
check("A buy: platform 0.5%, base 0.5%, tax 1% of the 0.01 ETH input", taxed.fee_platform === "50000000000000" && taxed.fee_base === "50000000000000" && taxed.fee_tax === "100000000000000");

// Net vs gross, from the router inputs the fixture recorded.
const stepIn = (label: string) => BigInt(f.steps.find((s) => s.label === label)!.amountIn);
const feeTotal = (r: { fee_platform: string | null; fee_base: string | null; fee_tax: string | null }) => BigInt(r.fee_platform!) + BigInt(r.fee_base!) + BigInt(r.fee_tax!);
for (const label of ["A.snipe.whitelisted", "A.snipe.taxed", "A.buy", "A.buy.afterStake1", "A.buy.afterStake2"]) {
  const r = stepSwap(label);
  check(`${label}: the buy's Swap amount is NET of the fee (net + fee = router input)`, -BigInt(r.amount0) + feeTotal(r) === stepIn(label));
  check(`${label}: volume_eth is the gross amount, i.e. the router input in ETH`, Math.abs(r.volume_eth! - Number(stepIn(label)) / 1e18) < 1e-12);
}
const usdgBuy = stepSwap("B.buy");
const bTokenIs0 = BigInt(L("B").token) < BigInt(USDG);
check("B.buy: the USDG-side Swap amount is net too (net + fee = 100 USDG input)", -BigInt(bTokenIs0 ? usdgBuy.amount1 : usdgBuy.amount0) + feeTotal(usdgBuy) === stepIn("B.buy"));
check("B.buy: volume_eth is 100 USDG at the context's price (0.25 ETH each)", Math.abs(usdgBuy.volume_eth! - 25) < 1e-9);
const btcBuy = stepSwap("C.buy");
check("C.buy: the cbBTC-side Swap amount is net too (net + fee = 1,000,000 units)", -BigInt(BigInt(L("C").token) < BigInt(L("C").pair) ? btcBuy.amount1 : btcBuy.amount0) + feeTotal(btcBuy) === stepIn("C.buy"));
const sell = stepSwap("A.sell");
check("A.sell: the Swap amount is GROSS (the fee is exactly 2% of it, so it was taken after)", feeTotal(sell) === (BigInt(sell.amount0) * 200n) / 10_000n && BigInt(sell.amount0) > 0n);
check("A.sell: volume_eth is that gross amount", Math.abs(sell.volume_eth! - Number(sell.amount0) / 1e18) < 1e-12);

// The buy-back.
const bb = swapRows.find((r) => r.is_fee_liquidation)!;
check("the buy-back swap is a fee liquidation with no wallet and no fee", swapRows.filter((r) => r.is_fee_liquidation).length === 1 && bb.wallet === null && bb.fee_platform === null && bb.fee_base === null && bb.fee_tax === null && bb.sender === f.contracts.escrow);

// ---- Staking rewards ----
const stakingPools = new Set<string>(f.launches.map((l) => l.stakingPool));
const notified = events.filter((e) => e.kind === "rewardNotified");
const poolRewards = notified.filter((e) => stakingPools.has(e.address));
const rewardRow = (e: V2Event, dest: 0 | 1) => stakingRewardRow(e, { chainDbId: CHAIN_DB_ID, launchId: 1, blockTime: blockTime(f, e.blockNumber), pair: { address: ZERO as Address, decimals: 18 }, dest });
const rr = rewardRow(poolRewards[0], 0);
check("staking rewards: only the staking pool's RewardNotified are dest 0 (2 of the 5)", poolRewards.length === 2);
check("reward row: amount in weth_amount, zero token splits, currency and decimals", rr.weth_amount === String(poolRewards[0].args.amount) && rr.token_to_rewards === "0" && rr.token_to_bonus_reserve === "0" && rr.reward_currency === ZERO && rr.reward_decimals === 18 && rr.dest === 0);
check("reward row: pool address, tx, log index, block, timestamp", rr.staking_pool_address === poolRewards[0].address && rr.tx_hash === poolRewards[0].txHash && rr.log_index === poolRewards[0].logIndex && rr.block_number === poolRewards[0].blockNumber.toString() && rr.timestamp === blockTime(f, poolRewards[0].blockNumber).toISOString());
check("a vault notification is recorded with dest 1", rewardRow(notified.find((e) => !stakingPools.has(e.address))!, 1).dest === 1);

// ---- Burns ----
const bbEvent = events.find((e) => e.kind === "buyback")!;
const burn = burnRow(bbEvent, { chainDbId: CHAIN_DB_ID, launchId: 3, blockTime: blockTime(f, bbEvent.blockNumber) });
check("burn row: the escrow burned the tokens bought back, as an auto_claim", burn.burner === f.contracts.escrow && burn.amount === String(bbEvent.args.tokensBurned) && burn.source === "auto_claim" && burn.fee_locker_position_id === null && burn.claim_tx_hash === bbEvent.txHash);
check("burn row: keyed by the buy-back event's tx and log index", burn.tx_hash === bbEvent.txHash && burn.log_index === bbEvent.logIndex);
check("the burned amount is the buy-back swap's token side", BigInt(burn.amount) === (BigInt(L("C").token) < BigInt(L("C").pair) ? BigInt(bb.amount0) : BigInt(bb.amount1)));

// ---- Fee and snipe attribution when one transaction swaps a pool more than once ----
// Logs are shaped as the hook emits them: a beforeSwap fee before its Swap; an afterSwap fee after it, with
// the ERC-6909 mint's Transfer (not decoded, so only a gap in the log indexes) in between; a snipe after.
const P1 = L("A").poolId;
const P2 = L("B").poolId;
const router = f.contracts.universalRouter;
const hook = f.chain.hook;
const escrow = f.chain.escrow;
const mk = (n: number) => ("0x" + n.toString(16).padStart(64, "0")) as Hex;
const swapLog = (pool: Hex, a0: bigint, idx: number, tx: Hex, sender: Address = router) =>
  makeLog(f.chain.poolManager, v2Abis.poolManagerSwapEvent as Abi, "Swap", { id: pool, sender, amount0: a0, amount1: -a0 * 1000n, sqrtPriceX96: 7n, liquidity: 8n, tick: 9, fee: 0 }, idx, tx);
const feeLog = (pool: Hex, total: bigint, idx: number, tx: Hex) =>
  makeLog(hook, v2Abis.hook as Abi, "FeeTaken", { id: pool, platform: total / 4n, baseDest: total / 4n, tax: total - 2n * (total / 4n) }, idx, tx);
const snipeLog = (pool: Hex, tokens: bigint, idx: number, tx: Hex) =>
  makeLog(hook, v2Abis.hook as Abi, "SnipeTaxTaken", { id: pool, buyer: f.steps[0].wallet, tokens }, idx, tx);
const buybackLog = (pool: Hex, idx: number, tx: Hex) =>
  makeLog(escrow, v2Abis.escrow as Abi, "BoughtBackAndBurned", { id: pool, pairIn: 5000n, tokensBurned: 5_000_000n }, idx, tx);

const swapCtx = { chainDbId: 1, launchId: 1, tokenIsCurrency0: false, txFrom: f.steps[0].wallet, blockTime: new Date(0), pairToEth: 1, pairDecimals: 6, creatorTaxBps: 100, escrow: f.contracts.escrow };
const knownPools = () => ({ pools: new Set([P1, P2]), stakingPools: new Map<Address, bigint>(), vaults: new Map<Address, bigint>() });

/** Decodes one transaction's logs and builds every swap row, the way the indexer would (the pair has 6 decimals, 1 ETH each). */
function txRows(logs: Log[]) {
  const evs = decodeV2Logs(logs, knownPools(), [f.chain]);
  const rows = evs.filter((e) => e.kind === "swap").map((e) => swapRow(e, evs, swapCtx));
  const fees = evs.filter((e) => e.kind === "fee");
  const attributed = rows.reduce((sum, r) => sum + (r.fee_platform === null ? 0n : BigInt(r.fee_platform) + BigInt(r.fee_base!) + BigInt(r.fee_tax!)), 0n);
  const taken = fees.reduce((sum, e) => sum + (e.args.platform as bigint) + (e.args.baseDest as bigint) + (e.args.tax as bigint), 0n);
  return { rows, attributed, taken };
}
const total = (r: { fee_platform: string | null; fee_base: string | null; fee_tax: string | null }) => (r.fee_platform === null ? null : BigInt(r.fee_platform) + BigInt(r.fee_base!) + BigInt(r.fee_tax!));
const near = (x: number, y: number) => Math.abs(x - y) < 1e-9;

{
  // Two exact-in sells on one pool: Swap1(0) T(1) Fee1(2) Swap2(3) T(4) Fee2(5). Nearest-by-index gave Fee1 to
  // Swap2, Swap1 nothing and dropped Fee2.
  const tx = mk(101);
  const t = txRows([swapLog(P1, 1_000_000n, 0, tx), feeLog(P1, 20_000n, 2, tx), swapLog(P1, 2_000_000n, 3, tx), feeLog(P1, 40_000n, 5, tx)]);
  check("two exact-in sells on one pool: each swap gets its own afterSwap fee", total(t.rows[0]) === 20_000n && total(t.rows[1]) === 40_000n);
  check("two exact-in sells: no fee dropped or double-assigned, volumes are the gross event amounts", t.attributed === t.taken && near(t.rows[0].volume_eth!, 1) && near(t.rows[1].volume_eth!, 2));
}
{
  // An exact-in buy (fee before its Swap, snipe after) then an exact-in sell (fee after its Swap) on one pool.
  const tx = mk(102);
  const t = txRows([feeLog(P1, 20_000n, 0, tx), swapLog(P1, -980_000n, 1, tx), snipeLog(P1, 777n, 2, tx), swapLog(P1, 500_000n, 3, tx), feeLog(P1, 10_000n, 5, tx)]);
  check("a buy then a sell on one pool: the buy has its beforeSwap fee and the snipe, the sell its afterSwap fee", total(t.rows[0]) === 20_000n && t.rows[0].snipe_tax_tokens === "777" && total(t.rows[1]) === 10_000n && t.rows[1].snipe_tax_tokens === null);
  check("a buy then a sell: fees all attributed once; the buy's volume adds its fee back (net event), the sell's does not", t.attributed === t.taken && near(t.rows[0].volume_eth!, 1) && near(t.rows[1].volume_eth!, 0.5));
}
{
  // Two exact-out buys (fee after the Swap, feeOnNet = ceil(net * 200 / 9800)): the event shows the pool's
  // input, net of the fee, so the trader paid that plus the fee and volume_eth must include it.
  const tx = mk(103);
  const t = txRows([swapLog(P1, -1_000_000n, 0, tx), feeLog(P1, 20_409n, 2, tx), swapLog(P1, -2_000_000n, 3, tx), feeLog(P1, 40_817n, 5, tx)]);
  check("two exact-out buys on one pool: each swap gets its own afterSwap fee", total(t.rows[0]) === 20_409n && total(t.rows[1]) === 40_817n);
  check("two exact-out buys: no fee dropped, and volume_eth is the event amount plus the fee (a buy's event is net)", t.attributed === t.taken && near(t.rows[0].volume_eth!, 1.020409) && near(t.rows[1].volume_eth!, 2.040817));
}
{
  // Swaps on two pools in one transaction, their hook logs interleaved.
  const tx = mk(104);
  const t = txRows([feeLog(P1, 20_000n, 0, tx), swapLog(P1, -980_000n, 1, tx), snipeLog(P1, 555n, 2, tx), swapLog(P2, 700_000n, 3, tx), feeLog(P2, 14_000n, 5, tx)]);
  check("swaps on two pools: each gets its own pool's fee and snipe", total(t.rows[0]) === 20_000n && t.rows[0].snipe_tax_tokens === "555" && total(t.rows[1]) === 14_000n && t.rows[1].snipe_tax_tokens === null);
  check("swaps on two pools: no fee dropped or double-assigned", t.attributed === t.taken && near(t.rows[0].volume_eth!, 1) && near(t.rows[1].volume_eth!, 0.7));
}
{
  // An exact-in sell and a same-pool buy-back in one transaction: the buy-back pays no fee and is not the trader's.
  const tx = mk(105);
  const t = txRows([swapLog(P1, 1_000_000n, 0, tx), feeLog(P1, 20_000n, 2, tx), swapLog(P1, -5_000n, 3, tx, escrow), buybackLog(P1, 5, tx)]);
  check("a sell then a buy-back on one pool: the sell keeps its fee, the buy-back has none and no wallet", total(t.rows[0]) === 20_000n && total(t.rows[1]) === null && t.rows[1].is_fee_liquidation && t.rows[1].wallet === null && t.rows[0].wallet !== null);
  check("a sell then a buy-back: nothing dropped", t.attributed === t.taken);
}
{
  // A buy-back before a trade: the trade's beforeSwap fee must not go to the buy-back.
  const tx = mk(106);
  const t = txRows([swapLog(P1, -5_000n, 0, tx, escrow), buybackLog(P1, 2, tx), feeLog(P1, 20_000n, 3, tx), swapLog(P1, -980_000n, 4, tx)]);
  check("a buy-back then a buy on one pool: the buy gets the fee", total(t.rows[0]) === null && total(t.rows[1]) === 20_000n && t.attributed === t.taken);
}
{
  // An exact-in buy (fee before) then an exact-out sell (fee before, asking 980,000 out): the pool pays out
  // the 980,000 plus the fee of 20,000, so the sell's event is +1,000,000 (gross) and its volume 1.00.
  const tx = mk(107);
  const t = txRows([feeLog(P1, 20_000n, 0, tx), swapLog(P1, -980_000n, 1, tx), feeLog(P1, 20_000n, 2, tx), swapLog(P1, 1_000_000n, 3, tx)]);
  check("two beforeSwap-fee swaps in a row: each gets its own", total(t.rows[0]) === 20_000n && total(t.rows[1]) === 20_000n && t.attributed === t.taken);
  check("a buy's event is net and an exact-out sell's is gross: both volumes are 1.00", near(t.rows[0].volume_eth!, 1) && near(t.rows[1].volume_eth!, 1));
}
{
  // A dust sell that paid no fee, then two exact-in buys with beforeSwap fees: the dust swap's expected afterSwap
  // fee is 0, so it must not take the next swap's beforeSwap fee.
  const tx = mk(109);
  const t = txRows([swapLog(P1, 40n, 0, tx), feeLog(P1, 20_000n, 1, tx), swapLog(P1, -980_000n, 2, tx), feeLog(P1, 40_000n, 3, tx), swapLog(P1, -1_960_000n, 4, tx)]);
  check("a dust sell with no fee, then two buys: the dust swap has none, each buy its own", total(t.rows[0]) === null && total(t.rows[1]) === 20_000n && total(t.rows[2]) === 40_000n && t.attributed === t.taken);
}
{
  // The same with the dust sell last, and a fee-paying sell before it: afterSwap fees stay with their own swaps.
  const tx = mk(110);
  const t = txRows([swapLog(P1, 1_000_000n, 0, tx), feeLog(P1, 20_000n, 2, tx), swapLog(P1, 40n, 3, tx), feeLog(P1, 20_000n, 4, tx), swapLog(P1, -980_000n, 5, tx)]);
  check("a sell, a dust sell with no fee, then a buy: the fee after the dust sell is the buy's beforeSwap fee", total(t.rows[0]) === 20_000n && total(t.rows[1]) === null && total(t.rows[2]) === 20_000n && t.attributed === t.taken);
}
{
  // The escrow's swap is a buy-back even when no BoughtBackAndBurned was emitted (the escrow returns without
  // the event when it paid nothing): no wallet, no fee, and the trade beside it is unaffected.
  const tx = mk(111);
  const t = txRows([swapLog(P1, 1_000_000n, 0, tx), feeLog(P1, 20_000n, 2, tx), swapLog(P1, 0n, 3, tx, escrow)]);
  check("an escrow-sender swap without a buy-back event is still a buy-back row", t.rows[1].is_fee_liquidation && t.rows[1].wallet === null && total(t.rows[1]) === null && !t.rows[0].is_fee_liquidation && total(t.rows[0]) === 20_000n && t.attributed === t.taken);
}
{
  // A same-pool FeeTaken in the transaction without its swap beside it must not throw and must not be attributed
  // to anything: the swap is built from a sameTx that holds only the stray fee.
  const tx = mk(108);
  const evs = decodeV2Logs([swapLog(P1, 1_000_000n, 0, tx), feeLog(P1, 20_000n, 1, tx)], knownPools(), [f.chain]);
  let threw = false;
  let r: ReturnType<typeof swapRow> | undefined;
  try { r = swapRow(evs.find((e) => e.kind === "swap")!, evs.filter((e) => e.kind === "fee"), swapCtx); } catch { threw = true; }
  check("a same-pool fee event with no swap beside it is not attributed and does not throw", !threw && r!.fee_platform === null && r!.snipe_tax_tokens === null);
}

// ---- The Dest enum the rows' base_dest / tax_dest / fee_mode / dest values rely on ----
const here = dirname(fileURLToPath(import.meta.url));
const solidity = readFileSync(join(here, "..", "..", "..", "v2", "contracts", "interfaces", "IIgnitionXHook.sol"), "utf8");
const members = (solidity.match(/enum\s+Dest\s*\{([^}]*)\}/)?.[1] ?? "").split(",").map((m) => m.trim()).filter(Boolean);
check("DEST matches the enum's declaration order in IIgnitionXHook.sol", members.length === 3 && members.every((m, i) => (DEST as Record<string, number>)[m] === i));
check("the generated ABI types the launch's destinations as the enum (uint8)", (v2Abis.factory as unknown as any[]).find((x) => x.name === "TokenLaunchedV2").inputs.filter((i: any) => i.name === "baseDest" || i.name === "taxDest").every((i: any) => i.internalType === "enum Dest" && i.type === "uint8"));
check("decoded from the fixture: A's base dest is Stakers and its tax dest Creator, C's base dest is Burn", a.base_dest === DEST.Stakers && a.tax_dest === DEST.Creator && c.base_dest === DEST.Burn && b.base_dest === DEST.Creator);

// --- The pool key the hook returns, checked against the launch's pool id ---------------------------------
{
  const keyOf = (label: string, tickSpacing: number) => {
    const l = L(label);
    const [currency0, currency1] = BigInt(l.token) < BigInt(l.pair) ? [l.token, l.pair] : [l.pair, l.token];
    return { currency0, currency1, fee: 0, tickSpacing, hooks: f.contracts.hook };
  };
  check("v4PoolId of each fixture launch's key (spacing 200, fee 0, the hook) is its pool id",
    ["A", "B", "C"].every((x) => v4PoolId(keyOf(x, 200)) === L(x).poolId.toLowerCase()));
  const a200 = tickSpacingFromPoolKey(keyOf("A", 200), L("A").poolId);
  check("a key that hashes to the pool id gives its tick spacing", "tickSpacing" in a200 && a200.tickSpacing === 200);
  const k60 = keyOf("A", 60);
  const r60 = tickSpacingFromPoolKey(k60, v4PoolId(k60));
  check("a pool created with another spacing (60) gets that spacing, not the default", "tickSpacing" in r60 && r60.tickSpacing === 60 && DEFAULT_TICK_SPACING === 200);
  const wrong = tickSpacingFromPoolKey(keyOf("A", 60), L("A").poolId);
  check("a key that does not hash to the pool id is refused with the reason", "error" in wrong && wrong.error.includes("hashes to"));
  const empty = tickSpacingFromPoolKey({ currency0: ZERO, currency1: ZERO, fee: 0, tickSpacing: 0, hooks: ZERO }, L("A").poolId);
  check("the empty key a hook returns for an unknown id is refused", "error" in empty);
  check("row A carries the spacing it is given", row("A").tick_spacing === 200 && launchRow(launchEvent("A"), { chainDbId: 1, blockTime: new Date(0), pair: pairOf("A"), name: "n", symbol: "s", tickSpacing: 60 }).tick_spacing === 60);
}

if (failures) process.exit(1);
