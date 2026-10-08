// indexV2Range end to end: the recorded fork scenario (fixtures/fork-scenario.json) replayed through a fake
// client that serves its logs, blocks and transactions, into the in-memory store, which keeps the
// database's keys. Also: the V2_ENABLED gate makes no calls at all when off, re-running a range writes
// nothing new, pool ids are fetched in batches of 50, and the backfill's dry run over the same history.
import { getAddress, toEventSelector, type Abi, type AbiEvent, type Address, type Hex, type Log } from "viem";
import { v2Abis } from "./config.js";
import { blockTime, loadFixture, makeLog } from "./fixture.js";
import { backfillV2, ID_BATCH, indexV2Range, runV2Pass, type V2Client } from "./ingest.js";
import { resetPairPriceCache } from "./pricing.js";
import { GRADUATION_ETH_THRESHOLD, memoryV2Store, type V2LaunchRef } from "./store.js";

let failures = 0;
const check = (n: string, c: boolean, detail = "") => { console.log(`${c ? "ok  " : "FAIL"} ${n}${!c && detail ? ` (${detail})` : ""}`); if (!c) failures++; };
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(Math.abs(b) * 1e-9, 1e-18);

const f = loadFixture();
const CHAIN_DB_ID = 7;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const DEAD = "0x000000000000000000000000000000000000dEaD" as Address;
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const CBBTC = "0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4" as Address;
const L = (label: string) => f.launches.find((l) => l.label === label)!;

// The pairs' reference pools on the fake chain. USDG sorts below WETH (token0 of its pool), cbBTC above
// (token1), so both orientations are exercised.
const ORACLE: Record<string, { pool: Address; token0: Address; token1: Address; tick: number }> = {
  [USDG.toLowerCase()]: { pool: "0x000000000000000000000000000000000000a001", token0: USDG, token1: WETH, tick: 196_000 },
  [CBBTC.toLowerCase()]: { pool: "0x000000000000000000000000000000000000a002", token0: WETH, token1: CBBTC, tick: -264_000 },
};
const DECIMALS: Record<string, number> = { [WETH.toLowerCase()]: 18, [USDG.toLowerCase()]: 6, [CBBTC.toLowerCase()]: 8 };
const expectedPairEth: Record<string, number> = {
  [ZERO]: 1,
  [USDG.toLowerCase()]: Math.pow(1.0001, 196_000) * 1e-12,
  [CBBTC.toLowerCase()]: (1 / Math.pow(1.0001, -264_000)) * 1e-10,
};
const pairEth = (pair: string) => (BigInt(pair) === 0n ? 1 : expectedPairEth[pair.toLowerCase()]);

// Launched-token Transfers the scenario did not record (its producer only kept the V2 contracts' logs):
// the buy-back's burn from the escrow, a holder's own burn to the dead address, a plain transfer and a
// zero-value one. Placed in real transactions of the scenario so they have block times.
const transferAbi = v2Abis.erc20 as Abi;
const buybackTx = f.logs.find((l) => l.topics[0] === toEventSelector((v2Abis.escrow as readonly AbiEvent[]).find((x) => x.type === "event" && x.name === "BoughtBackAndBurned")!))!;
const at = (log: Log, block: bigint) => ({ ...log, blockNumber: block }) as Log;
const holder = getAddress("0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65");
const otherTx = f.logs.find((l) => l.blockNumber === 83687004n)!;
const extraTransfers: Log[] = [
  at(makeLog(L("C").token, transferAbi, "Transfer", { from: f.contracts.escrow, to: ZERO, value: 123_456n }, 3, buybackTx.transactionHash!), buybackTx.blockNumber!),
  at(makeLog(L("A").token, transferAbi, "Transfer", { from: holder, to: DEAD, value: 5_000n }, 70, otherTx.transactionHash!), otherTx.blockNumber!),
  at(makeLog(L("A").token, transferAbi, "Transfer", { from: holder, to: L("B").creator, value: 7_000n }, 71, otherTx.transactionHash!), otherTx.blockNumber!),
  at(makeLog(L("A").token, transferAbi, "Transfer", { from: holder, to: L("B").creator, value: 0n }, 72, otherTx.transactionHash!), otherTx.blockNumber!),
];
const allLogs = [...f.logs, ...extraTransfers];

function fakeClient() {
  const calls: { method: string; args: any }[] = [];
  const client: V2Client = {
    async getLogs(args: any) {
      calls.push({ method: "getLogs", args });
      const addrs = new Set((Array.isArray(args.address) ? args.address : [args.address]).map((a: string) => a.toLowerCase()));
      const topic0 = args.event ? toEventSelector(args.event) : null;
      const ids = args.args?.id ? new Set((args.args.id as string[]).map((x) => x.toLowerCase())) : null;
      return allLogs.filter(
        (l) =>
          addrs.has(l.address.toLowerCase()) &&
          l.blockNumber! >= args.fromBlock &&
          l.blockNumber! <= args.toBlock &&
          (!topic0 || l.topics[0] === topic0) &&
          (!ids || ids.has(String(l.topics[1]).toLowerCase())),
      );
    },
    async getBlock({ blockNumber }) {
      calls.push({ method: "getBlock", args: blockNumber });
      return { timestamp: BigInt(f.blocks[blockNumber.toString()]) };
    },
    async getTransaction({ hash }) {
      calls.push({ method: "getTransaction", args: hash });
      return { from: f.txs[hash].from };
    },
    async readContract({ address, functionName, args }) {
      calls.push({ method: `readContract:${functionName}`, args: address });
      const a = address.toLowerCase();
      const launch = f.launches.find((l) => l.token.toLowerCase() === a);
      if (launch && functionName === "name") return `Ignition X fixture ${launch.label}`;
      if (launch && functionName === "symbol") return `IGXFX${launch.label}`;
      if (functionName === "pairConfig") return { enabled: true, decimals: 0, tickSpacing: 200, oraclePool: ORACLE[String(args![0]).toLowerCase()].pool, minOracleLiquidity: 1n };
      const oracle = Object.values(ORACLE).find((o) => o.pool.toLowerCase() === a);
      if (oracle && functionName === "token0") return oracle.token0;
      if (oracle && functionName === "token1") return oracle.token1;
      if (oracle && functionName === "slot0") return [0n, oracle.tick, 0, 0, 0, 0, true];
      if (functionName === "decimals" && a in DECIMALS) return DECIMALS[a];
      throw new Error(`fake chain: unexpected ${functionName} on ${address}`);
    },
  };
  return { client, calls };
}

// The fixture's chain covers every block of the scenario.
const blocks = Object.keys(f.blocks).map(BigInt).sort((x, y) => (x < y ? -1 : 1));
const FROM = f.chain.startBlock;
const TO = blocks[blocks.length - 1];

// ===================================================================================================
// The gate
// ===================================================================================================
{
  let touches = 0;
  // Any property read or call on either object counts, so "no calls" means nothing was even looked up.
  const counting = (): any => new Proxy(function () {}, { get: () => { touches++; return counting(); }, apply: () => { touches++; return counting(); } });
  for (const env of [{}, { V2_ENABLED: "1" }, { V2_ENABLED: "TRUE" }, { V2_ENABLED: "true " }, { V2_ENABLED: "false" }]) {
    const r = await runV2Pass(4663, { client: counting(), supabase: counting(), chainDbId: 1 }, 1n, 10n, env);
    check(`V2_ENABLED=${JSON.stringify((env as any).V2_ENABLED)}: the pass is skipped`, r === null);
  }
  const r = await runV2Pass(1, { client: counting(), supabase: counting(), chainDbId: 1 }, 1n, 10n, { V2_ENABLED: "true" });
  check("V2_ENABLED=true on a chain without a V2 deployment: skipped", r === null);
  check("with V2 off, not one RPC or database call (nothing on either object is even read)", touches === 0, `${touches} touches`);
}

// ===================================================================================================
// One range over the whole scenario
// ===================================================================================================
resetPairPriceCache();
const { client, calls } = fakeClient();
const store = memoryV2Store();
const summary = await indexV2Range({ client, store, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
const s = store.state;
const launchId = (label: string) => [...s.launches.values()].find((l) => l.token_address === L(label).token)!.id;

// ---- Launches ----
check("3 launches upserted", s.launches.size === 3 && summary.launches === 3);
const launchRows = [...s.launches.values()];
const columns = [
  "chain_id", "position_id", "token_address", "pool_address", "creator", "name", "symbol", "nft_token_id", "tx_hash", "block_number", "timestamp",
  "project_token_is_token0", "fee_mode", "version", "pool_id", "pair_currency", "pair_symbol", "pair_decimals", "token_is_currency0", "tick_spacing",
  "range_tick_lower", "range_tick_upper", "oracle_mean_tick", "creator_tax_bps", "base_dest", "tax_dest", "stealth_until", "staking_pool_address",
  "creator_vault_address", "first_buy_amount", "first_buy_tokens_out",
];
check("every launch row carries every column (V1's three null, fee_mode null only for the Burn launch)", launchRows.every((r) =>
  columns.every((c) => c in r) &&
  columns.every((c) => (r as any)[c] !== undefined) &&
  r.position_id === null && r.pool_address === null && r.nft_token_id === null &&
  (r.fee_mode !== null || r.base_dest === 2)));
check("names and symbols are read from the tokens", launchRows.every((r) => r.name.startsWith("Ignition X fixture ") && r.symbol.startsWith("IGXFX")));
check("pair symbol and decimals from the deployment record", s.launches.get(L("B").token.toLowerCase())!.pair_symbol === "USDG" && s.launches.get(L("C").token.toLowerCase())!.pair_decimals === 8 && s.launches.get(L("A").token.toLowerCase())!.pair_symbol === "ETH");
check("launch rows carry the chain's database id and the scenario's pool ids", launchRows.every((r) => r.chain_id === CHAIN_DB_ID) && launchRows.map((r) => r.pool_id).sort().join() === f.launches.map((l) => l.poolId).sort().join());
check("launches were written before anything that needs their ids", store.calls.indexOf("upsertLaunches") < store.calls.indexOf("upsertWhitelist") && store.calls.indexOf("upsertLaunches") < store.calls.indexOf("insertSwaps"));

// ---- Whitelist ----
const wl = [...s.whitelist.values()];
const wallet = (label: string) => f.steps.find((x) => x.label === label)!.wallet;
check("whitelist rows for A: its two wallets, nothing for B or C", wl.length === 2 && wl.every((r) => r.launch_id === launchId("A")) && wl.some((r) => r.wallet === wallet("A.snipe.whitelisted")));

// ---- Swaps ----
const swaps = [...s.swaps.values()];
const trades = swaps.filter((r) => !r.is_fee_liquidation);
check("10 swap rows: 9 trades and the buy-back", swaps.length === 10 && trades.length === 9 && summary.swaps === 10);
check("each trade's wallet is its transaction's sender; the buy-back has none", trades.every((r) => r.wallet === getAddress(f.txs[r.tx_hash].from)) && swaps.find((r) => r.is_fee_liquidation)!.wallet === null);
check("the steps' wallets are all there", f.steps.every((st) => trades.some((r) => r.tx_hash === st.txHash && r.wallet === st.wallet)));
const launchOfRow = (launch_id: number | bigint) => launchRows.find((l) => l.id === Number(launch_id))!;
check("every swap has a positive volume_eth", swaps.every((r) => r.volume_eth > 0));
check("volume_eth is valued with the pair's ETH price at the swap's block (B: 100 USDG gross)", near(swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "B.buy")!.txHash)!.volume_eth, 100 * pairEth(USDG)));
check("C's cbBTC buy: 1,000,000 units gross at cbBTC's ETH price", near(swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "C.buy")!.txHash)!.volume_eth, 0.01 * pairEth(CBBTC)));

// ---- Candles ----
const candles = [...s.candles.values()];
check("candles applied once per swap", candles.length === swaps.length && store.calls.filter((c) => c === "applyCandles").length === swaps.length);
check("every trade adds its volume_eth (> 0) and one trade; the buy-back adds neither", swaps.every((r) => {
  const c = s.candles.get(`${r.tx_hash.toLowerCase()}:${r.log_index}`)!;
  return r.is_fee_liquidation ? c.volumeEth === 0 && c.tradeCountDelta === 0 : c.volumeEth > 0 && c.volumeEth === r.volume_eth && c.tradeCountDelta === 1;
}));
let priceOk = true;
for (const r of swaps) {
  const l = launchOfRow(r.launch_id);
  const raw = Math.pow(1.0001, r.tick); // currency1 per currency0, raw units
  const pairPerTokenRaw = l.token_is_currency0 ? raw : 1 / raw;
  const pairPerToken = pairPerTokenRaw * Math.pow(10, 18 - l.pair_decimals);
  const expected = pairPerToken * pairEth(l.pair_currency) * 1e9;
  const c = s.candles.get(`${r.tx_hash.toLowerCase()}:${r.log_index}`)!;
  if (!near(c.priceEthMcap, expected)) { priceOk = false; console.log(`   price ${c.priceEthMcap} vs ${expected} for ${r.tx_hash}`); }
}
check("candle price = pair per token (from the tick, decimals-adjusted) x pairToEth x 1e9 supply", priceOk);
check("A's candle price is in V1's range (an ETH market cap of a few ETH, not wei)", (() => {
  const c = candles.find((x) => x.launchId === launchId("A"))!;
  return c.priceEthMcap > 0.1 && c.priceEthMcap < 1000;
})());
check("each candle carries the six interval buckets of the swap's time", candles.every((c) => c.buckets.length === 6 && c.buckets[0].interval === "1m"));

// ---- Graduation ----
let gradOk = true;
for (const r of swaps) {
  const l = launchOfRow(r.launch_id);
  const p = BigInt(l.token_is_currency0 ? r.amount1 : r.amount0);
  const g = s.graduation.get(`${r.tx_hash.toLowerCase()}:${r.log_index}`)!;
  const expected = (-Number(p) / Math.pow(10, l.pair_decimals)) * pairEth(l.pair_currency);
  if (!g || !near(Number(g.ethValueDelta), expected)) { gradOk = false; console.log(`   graduation ${g?.ethValueDelta} vs ${expected}`); }
}
check("graduation delta = the pool's pair-side net change, in ETH value", gradOk && s.graduation.size === 10);
check("a buy adds to the running total, a sell takes away", (() => {
  const buy = s.graduation.get(`${f.steps.find((x) => x.label === "A.buy")!.txHash.toLowerCase()}:${swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "A.buy")!.txHash)!.log_index}`)!;
  const sell = s.graduation.get(`${f.steps.find((x) => x.label === "A.sell")!.txHash.toLowerCase()}:${swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "A.sell")!.txHash)!.log_index}`)!;
  return Number(buy.ethValueDelta) > 0 && Number(sell.ethValueDelta) < 0;
})());
check("ETH-paired graduation deltas are exact decimal strings", [...s.graduation.values()].filter((g) => g.launchId === launchId("A")).every((g) => /^-?[0-9]+(\.[0-9]+)?$/.test(g.ethValueDelta)));
check("the graduation threshold is 4.2 ETH", GRADUATION_ETH_THRESHOLD === 4.2);

// ---- Staking rewards ----
const rewards = [...s.stakingRewards.values()];
check("5 reward notifications recorded", rewards.length === 5);
check("A's staking pool's are dest 0 in ETH", rewards.filter((r) => r.dest === 0).length === 2 && rewards.filter((r) => r.dest === 0).every((r) => r.launch_id === launchId("A") && r.reward_currency === ZERO && r.reward_decimals === 18 && r.staking_pool_address === L("A").stakingPool));
check("creator vaults' are dest 1, in their launch's pair", rewards.filter((r) => r.dest === 1).length === 3 && rewards.filter((r) => r.dest === 1).every((r) => {
  const l = launchOfRow(r.launch_id);
  return r.reward_currency === getAddress(l.pair_currency) && r.reward_decimals === l.pair_decimals && r.staking_pool_address === l.creator_vault_address;
}));
check("B's vault notification is in USDG", rewards.some((r) => r.launch_id === launchId("B") && r.reward_currency === USDG && r.reward_decimals === 6));

// ---- Burns ----
const burns = [...s.burns.values()];
const autoClaim = burns.filter((b) => b.source === "auto_claim");
check("the buy-back is one token_burns row, source auto_claim, burner the escrow, for C", autoClaim.length === 1 && autoClaim[0].launch_id === launchId("C") && autoClaim[0].burner === f.contracts.escrow && autoClaim[0].claim_tx_hash === buybackTx.transactionHash);
check("the buy-back's own Transfer(escrow -> 0) is not a second burn", !burns.some((b) => b.tx_hash === buybackTx.transactionHash && b.log_index === 3));
const spontaneous = burns.filter((b) => b.source === "spontaneous");
check("a holder's Transfer to the dead address is a spontaneous burn", spontaneous.length === 1 && spontaneous[0].burner === holder && spontaneous[0].amount === "5000" && spontaneous[0].launch_id === launchId("A") && spontaneous[0].claim_tx_hash === null);

// ---- Token transfers ----
const transfers = [...s.transfers.values()];
check("every non-zero launched-token Transfer updates the holder ledger (the escrow's burn included)", transfers.length === 3 && transfers.some((t) => t.from === f.contracts.escrow && t.to === ZERO && t.value === 123_456n));
check("a zero-value Transfer is skipped", !transfers.some((t) => t.value === 0n));
check("Transfers are scanned by the launched tokens' addresses with the Transfer topic", calls.some((c) => c.method === "getLogs" && c.args.event?.name === "Transfer" && c.args.address.length === 3));

// ---- Stakes ----
const stakes = [...s.stakeDeltas.values()];
check("A's stake and unstake as signed deltas for the staker", stakes.length === 2 && stakes.every((d) => d.launchId === launchId("A")) && stakes.some((d) => d.delta > 0n) && stakes.some((d) => d.delta < 0n) && stakes[0].wallet === stakes[1].wallet);
check("the unstake returns what was staked", stakes.reduce((sum, d) => sum + d.delta, 0n) === 0n);

// ---- CTO ----
const ctoLog = f.logs.find((l) => l.topics[0] === toEventSelector((v2Abis.hook as readonly AbiEvent[]).find((x) => x.type === "event" && x.name === "Cto")!))!;
check("Cto sets cto_at for B, at the block's time", s.cto.size === 1 && s.cto.get(launchId("B"))?.getTime() === blockTime(f, ctoLog.blockNumber!).getTime());

// ---- RPC shape ----
const swapCalls = calls.filter((c) => c.method === "getLogs" && c.args.event?.name === "Swap");
check("PoolManager logs are asked for by our pool ids (topics[1]), not the whole PoolManager", swapCalls.length === 1 && swapCalls[0].args.address === f.chain.poolManager && swapCalls[0].args.args.id.length === 3);
check("each block's time is read once", new Set(calls.filter((c) => c.method === "getBlock").map((c) => String(c.args))).size === calls.filter((c) => c.method === "getBlock").length);

// ===================================================================================================
// Re-running the same range writes nothing new
// ===================================================================================================
{
  const before = JSON.stringify(store.counts());
  const snapshot = JSON.stringify([...s.swaps.values(), ...s.candles.values(), ...s.graduation.values()], (_, v) => (typeof v === "bigint" ? v.toString() : v));
  const nameReads = calls.filter((c) => c.method === "readContract:name").length;
  await indexV2Range({ client, store, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  check("a second pass over the same range leaves every table as it was", JSON.stringify(store.counts()) === before, `${before} -> ${JSON.stringify(store.counts())}`);
  check("and leaves the swap, candle and graduation entries identical", JSON.stringify([...s.swaps.values(), ...s.candles.values(), ...s.graduation.values()], (_, v) => (typeof v === "bigint" ? v.toString() : v)) === snapshot);
  check("known launches are not re-upserted or re-read", store.calls.filter((c) => c === "upsertLaunches").length === 1 && calls.filter((c) => c.method === "readContract:name").length === nameReads);
}

// ===================================================================================================
// Ranges and batches
// ===================================================================================================
{
  const { client: c2, calls: calls2 } = fakeClient();
  const r = await indexV2Range({ client: c2, store: memoryV2Store(), chain: f.chain, chainDbId: CHAIN_DB_ID }, 1n, f.chain.startBlock - 1n);
  check("a range wholly before the V2 start block makes no calls", calls2.length === 0 && r.swaps === 0);
}
{
  // 120 launches already known: their pool ids, receivers and tokens go out in batches of 50.
  const seed: V2LaunchRef[] = Array.from({ length: 120 }, (_, i) => {
    const hex = (i + 1).toString(16).padStart(4, "0");
    return {
      id: 1000 + i,
      pool_id: `0x${hex.repeat(16)}` as Hex,
      token_address: getAddress(`0x${"1".repeat(36)}${hex}`),
      pair_currency: ZERO,
      pair_decimals: 18,
      token_is_currency0: false,
      creator_tax_bps: 0,
      staking_pool_address: getAddress(`0x${"2".repeat(36)}${hex}`),
      creator_vault_address: ZERO,
    };
  });
  const { client: c3, calls: calls3 } = fakeClient();
  await indexV2Range({ client: c3, store: memoryV2Store(seed), chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  const idBatches = calls3.filter((c) => c.method === "getLogs" && c.args.event?.name === "Swap").map((c) => c.args.args.id.length);
  check(`pool ids go to the PoolManager in batches of ${ID_BATCH} (123 ids: 50, 50, 23)`, ID_BATCH === 50 && idBatches.join() === "50,50,23", idBatches.join());
  check("every address filter is at most 50 long", calls3.filter((c) => c.method === "getLogs" && Array.isArray(c.args.address)).every((c) => c.args.address.length <= 50));
}

// ===================================================================================================
// The backfill's dry run over the same history, in small windows
// ===================================================================================================
{
  resetPairPriceCache();
  const { client: c4, calls: calls4 } = fakeClient();
  const dry = memoryV2Store();
  const total = await backfillV2({ client: c4, store: dry, chain: f.chain, chainDbId: CHAIN_DB_ID }, f.chain.startBlock, TO, { maxBlockRange: 5n, chunkDelayMs: 0, label: "test" });
  console.log(`   backfill dry run: ${JSON.stringify(total)}`);
  const windows = calls4.filter((c) => c.method === "getLogs" && Array.isArray(c.args.address) && c.args.address.length === 3 && !c.args.event).length;
  check("the backfill walks the history window by window", windows === Math.ceil(Number(TO - f.chain.startBlock + 1n) / 5));
  check("its counts equal the single-range pass", total.launches === 3 && total.whitelist === 2 && total.swaps === 10 && total.candles === 10 && total.graduation === 10 && total.stakingRewards === 5 && total.burns === 2 && total.stakeDeltas === 2 && total.transfers === 3 && total.cto === 1);
  check("and so does what it would write", JSON.stringify(dry.counts()) === JSON.stringify(store.counts()), `${JSON.stringify(dry.counts())} vs ${JSON.stringify(store.counts())}`);
}

console.log(failures === 0 ? "\ningest: all checks passed" : `\ningest: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
