// indexV2Range end to end: the recorded fork scenario (fixtures/fork-scenario.json) replayed through a fake
// client that serves its logs, blocks and transactions, into the in-memory store, which keeps the
// database's keys. Also: the V2_ENABLED gate makes no calls at all when off, re-running a range writes
// nothing new, pool ids are fetched in batches of 50, and the backfill's dry run over the same history.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { getAddress, toEventSelector, type Abi, type AbiEvent, type Address, type Hex, type Log } from "viem";
import { PROJECT_SUPPLY } from "../candles.js";
import { v2Abis } from "./config.js";
import { blockTime, loadFixture, makeLog } from "./fixture.js";
import {
  backfillV2, backfillV2UntilCaughtUp, BACKFILL_MAX_CATCHUP_ROUNDS, guardV2Pass, ID_BATCH, indexV2Range, runV2Pass, V2_GIVE_UP_AFTER_MS, V2_MAX_ATTEMPTS,
  type V2Client, type V2PassFailures,
} from "./ingest.js";
import { healSkippedRanges, reportSkippedV2Range, type SkippedRange } from "./skipped.js";
import { resetPairPriceCache } from "./pricing.js";
import { GRADUATION_ETH_THRESHOLD, graduationThreshold, memoryV2Store, supabaseV2Store, type V2LaunchRef, type V2Store } from "./store.js";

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
// Each pool's spot tick and its 300-second mean tick differ (as just after a one-block push), so the
// tests can tell which one a value used: candles and volume the spot, graduation the TWAP.
const ORACLE: Record<string, { pool: Address; token0: Address; token1: Address; tick: number; mean: number }> = {
  [USDG.toLowerCase()]: { pool: "0x000000000000000000000000000000000000a001", token0: USDG, token1: WETH, tick: 196_000, mean: 195_000 },
  [CBBTC.toLowerCase()]: { pool: "0x000000000000000000000000000000000000a002", token0: WETH, token1: CBBTC, tick: -264_000, mean: -263_000 },
};
const DECIMALS: Record<string, number> = { [WETH.toLowerCase()]: 18, [USDG.toLowerCase()]: 6, [CBBTC.toLowerCase()]: 8 };
const ethPer = (pair: string, tick: number) =>
  pair.toLowerCase() === USDG.toLowerCase() ? Math.pow(1.0001, tick) * 1e-12 : (1 / Math.pow(1.0001, tick)) * 1e-10;
const pairEth = (pair: string) => (BigInt(pair) === 0n ? 1 : ethPer(pair, ORACLE[pair.toLowerCase()].tick));
const pairEthTwap = (pair: string) => (BigInt(pair) === 0n ? 1 : ethPer(pair, ORACLE[pair.toLowerCase()].mean));

// The supply the fake factory reports is the contract's own constant, parsed from its source, so the test
// fails if the contract and V1's PROJECT_SUPPLY (which V1 candles are priced with) ever disagree.
const factorySource = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../v2/contracts/LaunchFactoryV2.sol"), "utf8");
const supplyMatch = factorySource.match(/TOTAL_SUPPLY\s*=\s*([0-9_]+)\s*ether/)!;
const TOTAL_SUPPLY = BigInt(supplyMatch[1].replace(/_/g, "")) * 10n ** 18n;

type FakeOptions = {
  /** The reference pool the factory's pairConfig names for `pair` at `block` (zero = disabled). */
  oracleAt?: (pair: string, block: bigint) => Address;
  minOracleLiquidity?: bigint;
  /** Throw this from a read, to model a node or contract failure. */
  fail?: (functionName: string, block: bigint | undefined) => Error | null;
  /** What hook.poolKey(id) answers (or throws); by default the launch's real key, spacing 200. */
  poolKey?: (id: string) => unknown;
};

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

function fakeClient(opts: FakeOptions = {}) {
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
    async readContract({ address, functionName, args, blockNumber }) {
      calls.push({ method: `readContract:${functionName}`, args: address, block: blockNumber } as any);
      const err = opts.fail?.(functionName, blockNumber);
      if (err) throw err;
      const a = address.toLowerCase();
      const launch = f.launches.find((l) => l.token.toLowerCase() === a);
      if (launch && functionName === "name") return `Ignition X fixture ${launch.label}`;
      if (launch && functionName === "symbol") return `IGXFX${launch.label}`;
      if (functionName === "TOTAL_SUPPLY" && a === f.chain.factory.toLowerCase()) return TOTAL_SUPPLY;
      if (functionName === "poolKey" && a === f.chain.hook.toLowerCase()) {
        const id = String(args![0]).toLowerCase();
        if (opts.poolKey) {
          const r = opts.poolKey(id);
          if (r instanceof Error) throw r;
          return r;
        }
        const l = f.launches.find((x) => x.poolId.toLowerCase() === id);
        // A hook answers an unknown id with an empty key, as a Solidity mapping does.
        if (!l) return { currency0: ZERO, currency1: ZERO, fee: 0, tickSpacing: 0, hooks: ZERO };
        const [currency0, currency1] = BigInt(l.token) < BigInt(l.pair) ? [l.token, l.pair] : [l.pair, l.token];
        return { currency0, currency1, fee: 0, tickSpacing: 200, hooks: f.chain.hook };
      }
      if (functionName === "pairConfig") {
        const pair = String(args![0]);
        const pool = opts.oracleAt ? opts.oracleAt(pair, blockNumber!) : ORACLE[pair.toLowerCase()].pool;
        return { enabled: BigInt(pool) !== 0n, decimals: 0, tickSpacing: 200, oraclePool: pool, minOracleLiquidity: opts.minOracleLiquidity ?? 1n };
      }
      const oracle = Object.values(ORACLE).find((o) => o.pool.toLowerCase() === a);
      if (oracle && functionName === "token0") return oracle.token0;
      if (oracle && functionName === "token1") return oracle.token1;
      if (oracle && functionName === "slot0") return [0n, oracle.tick, 0, 0, 0, 0, true];
      if (oracle && functionName === "liquidity") return 10n ** 18n;
      if (oracle && functionName === "observe") return [[0n, BigInt(oracle.mean) * 300n], [0n, 0n]];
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
check("every swap has a positive volume_eth", swaps.every((r) => r.volume_eth! > 0));
check("volume_eth is valued with the pair's ETH price at the swap's block (B: 100 USDG gross)", near(swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "B.buy")!.txHash)!.volume_eth!, 100 * pairEth(USDG)));
check("C's cbBTC buy: 1,000,000 units gross at cbBTC's ETH price", near(swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "C.buy")!.txHash)!.volume_eth!, 0.01 * pairEth(CBBTC)));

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
  const expected = pairPerToken * pairEth(l.pair_currency) * Number(TOTAL_SUPPLY / 10n ** 18n);
  const c = s.candles.get(`${r.tx_hash.toLowerCase()}:${r.log_index}`)!;
  if (!near(c.priceEthMcap, expected)) { priceOk = false; console.log(`   price ${c.priceEthMcap} vs ${expected} for ${r.tx_hash}`); }
}
check("candle price = pair per token (from the tick, decimals-adjusted) x spot pairToEth x the factory's TOTAL_SUPPLY", priceOk);
check("the factory's TOTAL_SUPPLY (1e9 tokens of 18 decimals) is the supply V1 candles use, so V1 and V2 market caps compare", TOTAL_SUPPLY === BigInt(PROJECT_SUPPLY) * 10n ** 18n && calls.filter((c) => c.method === "readContract:TOTAL_SUPPLY").length === 1);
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
  const expected = (-Number(p) / Math.pow(10, l.pair_decimals)) * pairEthTwap(l.pair_currency);
  if (!g || !near(Number(g.ethValueDelta), expected)) { gradOk = false; console.log(`   graduation ${g?.ethValueDelta} vs ${expected}`); }
}
check("graduation delta = the pool's pair-side net change, valued with the reference pool's TWAP (not its spot)", gradOk && s.graduation.size === 10);
check("spot and TWAP really differ here, so the two checks above tell them apart", Math.abs(pairEth(USDG) / pairEthTwap(USDG) - 1) > 0.05 && Math.abs(pairEth(CBBTC) / pairEthTwap(CBBTC) - 1) > 0.05);
check("a buy adds to the running total, a sell takes away", (() => {
  const buy = s.graduation.get(`${f.steps.find((x) => x.label === "A.buy")!.txHash.toLowerCase()}:${swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "A.buy")!.txHash)!.log_index}`)!;
  const sell = s.graduation.get(`${f.steps.find((x) => x.label === "A.sell")!.txHash.toLowerCase()}:${swaps.find((r) => r.tx_hash === f.steps.find((x) => x.label === "A.sell")!.txHash)!.log_index}`)!;
  return Number(buy.ethValueDelta) > 0 && Number(sell.ethValueDelta) < 0;
})());
check("ETH-paired graduation deltas are exact decimal strings", [...s.graduation.values()].filter((g) => g.launchId === launchId("A")).every((g) => /^-?[0-9]+(\.[0-9]+)?$/.test(g.ethValueDelta)));
check("the graduation threshold is 4.2 ETH", GRADUATION_ETH_THRESHOLD === 4.2);
check("Robinhood graduates at 4.2 ETH, Elysium at 118 HYPE", graduationThreshold(4663) === 4.2 && graduationThreshold(99901) === 118);
check("every swap is applied with its chain's threshold", [...s.graduation.values()].every((g) => g.threshold === graduationThreshold(f.chain.chainId)));
{
  const st = memoryV2Store();
  // The fixture's pairs are not in Elysium's deployment record, so their symbol is read from the token.
  const base = fakeClient().client;
  const client: V2Client = { ...base, readContract: async (a: any) => (a.functionName === "symbol" && a.address.toLowerCase() in DECIMALS ? "PAIR" : base.readContract(a)) };
  await indexV2Range({ client, store: st, chain: { ...f.chain, chainId: 99901 }, chainDbId: CHAIN_DB_ID }, FROM, TO);
  check("the same swaps on Elysium are applied with 118", st.state.graduation.size > 0 && [...st.state.graduation.values()].every((g) => g.threshold === 118));
}
{
  let sent: any;
  const st = supabaseV2Store({ rpc: async (_: string, args: any) => { sent = args; return { error: null }; } } as any);
  await st.applyGraduation({ launchId: 1, ethValueDelta: "5", threshold: 118, txHash: "0x01", logIndex: 0 });
  check("the database is given that threshold", sent.p_threshold === 118);
}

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


// ===================================================================================================
// The backfill catches up with the live cursor (launches the live indexer did not know yet)
// ===================================================================================================
// The live pass only indexes launches already in the database or launched inside its own range. Here the live
// indexer has run over (C1, TO] before the backfill wrote A and B (they launched before C1), so it recorded C
// and nothing of A or B in those blocks. The backfill starts with the cursor at C1. Without the catch-up rounds
// A's and B's activity in (C1, TO] is lost with no skipped range to show for it.
{
  const C1 = 83_686_998n; // after A (83686986) and B (83686997) launched, before most of their swaps
  const tuning = { maxBlockRange: 5n, chunkDelayMs: 0, label: "test" };
  const livePassFirst = async () => {
    resetPairPriceCache();
    const st = memoryV2Store();
    await indexV2Range({ client: fakeClient().client, store: st, chain: f.chain, chainDbId: CHAIN_DB_ID }, C1 + 1n, TO);
    return st;
  };
  const full = store.counts();

  const noRounds = await livePassFirst();
  await backfillV2UntilCaughtUp({ client: fakeClient().client, store: noRounds, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, C1, tuning, {
    readCursor: async () => TO, rounds: 0, settleMs: 0,
  });
  check("the gap is real: a backfill that stops at the cursor it started with misses A's and B's swaps after it",
    noRounds.state.swaps.size < full.swaps && noRounds.state.launches.size === 3, JSON.stringify(noRounds.counts()));

  const caught = await livePassFirst();
  const cursorReads: bigint[] = [];
  const extended: string[] = [];
  const r = await backfillV2UntilCaughtUp({ client: fakeClient().client, store: caught, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, C1, tuning, {
    readCursor: async () => { cursorReads.push(TO); return TO; },
    rounds: 2,
    settleMs: 0,
    onExtend: (round, from, to) => extended.push(`${round}:${from}-${to}`),
  });
  check("the first round re-reads the cursor and backfills (C1, cursor]; the second finds nothing new",
    cursorReads.length === 2 && extended.join() === `1:${C1 + 1n}-${TO}` && r.coveredTo === TO && r.extensions.length === 1, extended.join());
  check("after the rounds the database holds exactly what one pass over the whole history writes",
    JSON.stringify(caught.counts()) === JSON.stringify(full), `${JSON.stringify(caught.counts())} vs ${JSON.stringify(full)}`);

  // The cursor keeps moving while the rounds run: each round covers what the live indexer did meanwhile.
  const moving = await livePassFirst();
  const cursors = [C1 + 7n, TO, TO];
  const rounds: string[] = [];
  const r2 = await backfillV2UntilCaughtUp({ client: fakeClient().client, store: moving, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, C1, tuning, {
    readCursor: async () => cursors.shift()!,
    rounds: 3,
    settleMs: 0,
    onExtend: (round, from, to) => rounds.push(`${round}:${from}-${to}`),
  });
  check("a cursor that moves between rounds is followed round by round, with no gap and no overlap between extensions",
    rounds.join() === `1:${C1 + 1n}-${C1 + 7n},2:${C1 + 8n}-${TO}` && r2.coveredTo === TO, rounds.join());
  check("and the result is again the whole history", JSON.stringify(moving.counts()) === JSON.stringify(full));

  // The number of rounds is bounded whatever is asked for.
  let reads = 0;
  await backfillV2UntilCaughtUp({ client: fakeClient().client, store: memoryV2Store(), chain: f.chain, chainDbId: CHAIN_DB_ID }, TO, TO, tuning, {
    readCursor: async () => { reads++; return TO; },
    rounds: 10_000,
    settleMs: 0,
  });
  check(`the catch-up rounds are capped at ${BACKFILL_MAX_CATCHUP_ROUNDS}`, reads === BACKFILL_MAX_CATCHUP_ROUNDS, String(reads));
}

// ===================================================================================================
// The pool key: read once per new launch from the hook, checked against the pool id
// ===================================================================================================
{
  resetPairPriceCache();
  const { client: ck, calls: callsK } = fakeClient();
  const st = memoryV2Store();
  await indexV2Range({ client: ck, store: st, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  const keyReads = () => callsK.filter((c) => c.method === "readContract:poolKey");
  check("hook.poolKey is read once per new launch, from the hook, at the latest block (the key never changes)",
    keyReads().length === 3 && keyReads().every((c: any) => String(c.args).toLowerCase() === f.chain.hook.toLowerCase() && c.block === undefined));
  check("every launch row's tick_spacing is the one in the hook's key", [...st.state.launches.values()].every((l: any) => l.tick_spacing === 200));
  await indexV2Range({ client: ck, store: st, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  check("a launch already stored is not read again", keyReads().length === 3);

  const warns: string[] = [];
  const w0 = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a.map((x) => (typeof x === "string" ? x : inspect(x))).join(" ")); };
  resetPairPriceCache();
  const mismatched = memoryV2Store();
  await indexV2Range({
    client: fakeClient({ poolKey: () => ({ currency0: ZERO, currency1: WETH, fee: 0, tickSpacing: 60, hooks: f.chain.hook }) }).client,
    store: mismatched, chain: f.chain, chainDbId: CHAIN_DB_ID,
  }, FROM, TO);
  resetPairPriceCache();
  const failing = memoryV2Store();
  await indexV2Range({ client: fakeClient({ poolKey: () => new Error("poolKey rpc down") }).client, store: failing, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  console.warn = w0;
  check("a key that does not hash to the pool id is not trusted: the launch is indexed with spacing 200 and a warning",
    mismatched.state.launches.size === 3 && [...mismatched.state.launches.values()].every((l: any) => l.tick_spacing === 200) &&
    warns.filter((x) => x.includes("hashes to") && x.includes("keeping tick spacing 200")).length === 3, warns.join(" | "));
  check("a failing poolKey read does not stop the launch: spacing 200, a warning, and every other row as before",
    JSON.stringify(failing.counts()) === JSON.stringify(store.counts()) && warns.filter((x) => x.includes("poolKey rpc down")).length === 3);
}

// ===================================================================================================
// Unpriced pairs: a disabled reference, a thin reference pool
// ===================================================================================================
{
  // The owner disables cbBTC (oraclePool zero) before any C swap, while C's pool keeps trading.
  resetPairPriceCache();
  const warn = console.warn;
  console.warn = () => {};
  const { client: c5 } = fakeClient({ oracleAt: (pair) => (pair.toLowerCase() === CBBTC.toLowerCase() ? ZERO : ORACLE[pair.toLowerCase()].pool) });
  const st = memoryV2Store();
  const r = await indexV2Range({ client: c5, store: st, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  console.warn = warn;
  const cId = [...st.state.launches.values()].find((l) => l.token_address === L("C").token)!.id;
  const cSwaps = [...st.state.swaps.values()].filter((x) => x.launch_id === cId);
  check("disabled pair: its swaps are still recorded, with volume_eth null", cSwaps.length === 2 && cSwaps.every((x) => x.volume_eth === null));
  check("disabled pair: no candle and no graduation for them, and the pass does not throw",
    [...st.state.candles.values()].every((x) => x.launchId !== cId) && [...st.state.graduation.values()].every((x) => x.launchId !== cId));
  check("disabled pair: every other launch is indexed as before", st.state.swaps.size === 10 && st.state.candles.size === 8 && st.state.graduation.size === 8 && r.unpriced === 2);
}
{
  // B's reference pool is thinner than the pair's minOracleLiquidity: no graduation value, candles stay.
  resetPairPriceCache();
  const warn = console.warn;
  console.warn = () => {};
  const { client: c6 } = fakeClient({ minOracleLiquidity: 10n ** 30n });
  const st = memoryV2Store();
  await indexV2Range({ client: c6, store: st, chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  console.warn = warn;
  const aId = [...st.state.launches.values()].find((l) => l.token_address === L("A").token)!.id;
  check("thin reference pool: USDG and cbBTC swaps move no graduation total; ETH-paired A still does",
    [...st.state.graduation.values()].every((g) => g.launchId === aId) && st.state.graduation.size === 7);
  check("thin reference pool: their candles and volume still use the spot price", st.state.candles.size === 10 && [...st.state.swaps.values()].every((x) => x.volume_eth !== null));
}

// ===================================================================================================
// The retry cap: a V2 failure that never clears cannot stop V1 for good
// ===================================================================================================
// indexChain's tail, in order: the V1 sections' writes (idempotent), then the guarded V2 pass, then the
// checkpoint. A throw anywhere skips the checkpoint and the next poll re-runs the same range.
// The poll interval is POLL_INTERVAL_MS (8 s) in indexer.ts; the fake clock moves `stepMs` per poll.
async function simulatePolls(
  polls: number,
  v2: () => Promise<unknown>,
  stepMs = 5 * 60_000,
  onGiveUp: (skip: SkippedRange) => Promise<void> = async () => {},
) {
  const failures: V2PassFailures = new Map();
  let cursor = 1000n;
  let clock = 1_800_000_000_000;
  const v1Writes = new Map<string, string>();
  const advanced: boolean[] = [];
  const errors: string[] = [];
  const err = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.map((x) => (typeof x === "string" ? x : inspect(x))).join(" ")); };
  for (let i = 0; i < polls; i++) {
    const from = cursor + 1n;
    const to = cursor + 100n;
    try {
      v1Writes.set(`swaps ${from}-${to}`, "the V1 rows of this range"); // upserts on (tx_hash, log_index)
      await guardV2Pass(failures, "robinhood", from, to, v2, { now: () => clock, onGiveUp });
      cursor = to;
      advanced.push(true);
    } catch {
      advanced.push(false);
    }
    clock += stepMs;
  }
  console.error = err;
  return { cursor, v1Writes, advanced, errors };
}

const prunedErr = () => Object.assign(new Error("missing trie node abc (path ) state is not available"), { details: "missing trie node" });
const migrationMissing: any = {
  from: () => {
    const q: any = new Proxy({}, {
      get: (_, k) => (k === "then" ? (resolve: any) => resolve({ data: null, error: { code: "42703", message: "column launches.version does not exist" } }) : () => q),
    });
    return q;
  },
};
const rejectingStore = (): V2Store => ({ ...memoryV2Store(), upsertLaunches: async () => { throw { code: "23502", message: "null value in column violates not-null constraint" }; } });

const triggers: [string, () => Promise<unknown>, string][] = [
  ["a fake V2 pass that always throws", async () => { throw new Error("boom"); }, "boom"],
  ["V2_ENABLED=true before the migration (loadLaunches errors)", () =>
    runV2Pass(4663, { client: fakeClient().client, supabase: migrationMissing, chainDbId: 1 }, 83_175_453n, 83_175_553n, { V2_ENABLED: "true" }), "launches.version does not exist"],
  ["a launch upsert the database keeps rejecting", () => indexV2Range({ client: fakeClient().client, store: rejectingStore(), chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO), "not-null constraint"],
];
for (const [name, pass, cause] of triggers) {
  const r = await simulatePolls(V2_MAX_ATTEMPTS + 1, pass);
  const expected = [...Array(V2_MAX_ATTEMPTS - 1).fill(false), true, false].join();
  check(`${name}: with 5-minute polls the pass is retried until ${V2_MAX_ATTEMPTS} attempts over 10 minutes, then V1 checkpoints; a new range starts counting again`, r.advanced.join() === expected, r.advanced.join());
  check(`${name}: V1's writes are the same on every retry and the cursor moved exactly one range`, r.v1Writes.size === 2 && r.cursor === 1100n);
  const giveUp = r.errors.find((e) => e.includes("GIVING UP"));
  check(`${name}: the give-up is logged with the chain, the range, the backfill command and the error`,
    !!giveUp && giveUp.includes("[robinhood]") && giveUp.includes("1001–1100") && giveUp.includes("npm run backfill:v2") && giveUp.includes("BACKFILL_FROM_BLOCK=1001") && giveUp.includes(cause), giveUp);
}
{
  // A pass that fails once and then succeeds resets the count, so a later failure gets its full retries.
  let n = 0;
  const r = await simulatePolls(5, async () => { n++; if (n === 1 || n >= 3) throw new Error("flaky"); });
  check("a success resets the count", r.advanced.join() === "false,true,false,false,true", r.advanced.join());
}
{
  // A disabled pair is not a failure at all: the pass succeeds on the first poll.
  resetPairPriceCache();
  const warn = console.warn;
  console.warn = () => {};
  const r = await simulatePolls(1, () =>
    indexV2Range({ client: fakeClient({ oracleAt: () => ZERO }).client, store: memoryV2Store(), chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO));
  console.warn = warn;
  check("a disabled pair never trips the cap (its swaps are just unpriced)", r.advanced.join() === "true" && r.errors.length === 0);
}

{
  // A node that no longer has an old block's state refuses the same read every time, so retrying cannot help:
  // the range is given up on at the first failure (recorded and alerted like any give-up) instead of holding V1
  // back for ten minutes per range after a long downtime.
  const given: SkippedRange[] = [];
  const pass = () => {
    resetPairPriceCache();
    return indexV2Range({ client: fakeClient({ fail: (fn) => (fn === "slot0" ? prunedErr() : null) }).client, store: memoryV2Store(), chain: f.chain, chainDbId: CHAIN_DB_ID }, FROM, TO);
  };
  const r = await simulatePolls(2, pass, 8_000, async (s) => { given.push(s); });
  check("a pruned-state read (missing trie node) is given up on at its first failure: V1 checkpoints on every poll",
    r.advanced.join() === "true,true" && r.cursor === 1200n, r.advanced.join());
  const giveUp = r.errors.find((e) => e.includes("GIVING UP"));
  check("the pruned give-up says why, with the range, the heal command and the error",
    !!giveUp && giveUp.includes("1001–1100") && giveUp.includes("pruned") && giveUp.includes("BACKFILL_FROM_BLOCK=1001") && giveUp.includes("missing trie node"), giveUp);
  check("and the skipped range is recorded each time", given.length === 2 && given[0].fromBlock === 1001n && given[1].fromBlock === 1101n);
}

// ---- The give-up needs persistence: attempts AND time ----
{
  const failing = async () => { throw new Error("header not found"); };
  const quick = await simulatePolls(20, failing, 8_000);
  check("transient errors at 8-second polls do not give up within 20 polls (2.5 minutes)", quick.advanced.every((a) => !a) && !quick.errors.some((e) => e.includes("GIVING UP")));
  const given: SkippedRange[] = [];
  const persistent = await simulatePolls(80, failing, 8_000, async (s) => { given.push(s); });
  const firstAdvance = persistent.advanced.indexOf(true);
  check(`a failure persisting at 8-second polls gives up at the first poll ${V2_GIVE_UP_AFTER_MS / 60_000} minutes after the first failure (poll 76)`,
    V2_GIVE_UP_AFTER_MS === 600_000 && firstAdvance === 75 && persistent.advanced.filter((a) => a).length === 1, String(firstAdvance));
  check("the give-up hook gets the range and the error, once", given.length === 1 && given[0].fromBlock === 1001n && given[0].toBlock === 1100n && String(given[0].error).includes("header not found"));
  const slow = await simulatePolls(3, failing, 11 * 60_000);
  check(`time alone is not enough: two failures 11 minutes apart do not give up, the third (${V2_MAX_ATTEMPTS} attempts) does`, slow.advanced.join() === "false,false,true", slow.advanced.join());
  const hookFails = await simulatePolls(3, failing, 5 * 60_000, async () => { throw new Error("db down"); });
  check("a give-up hook that throws is logged and ignored: V1 still checkpoints", hookFails.advanced.join() === "false,false,true" && hookFails.errors.some((e) => e.includes("recording the skipped range failed")));
}

// ---- Recording a skipped range: the row, the alert, and never a throw ----
function recordingDb(insertResult: () => Promise<{ error: unknown }>) {
  const inserts: { table: string; row: any }[] = [];
  return { inserts, db: { from: (table: string) => ({ insert: (row: any) => { inserts.push({ table, row }); return insertResult(); } }) } };
}
function recordingFetch() {
  const posts: { url: string; body: any }[] = [];
  const post = (async (url: string, init: any) => { posts.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; }) as unknown as typeof fetch;
  return { posts, post };
}
{
  const skip: SkippedRange = { fromBlock: 1001n, toBlock: 1100n, error: new Error("missing trie node") };
  const env = { TELEGRAM_BOT_TOKEN: "TOKEN", PROBETS_ALERT_CHAT_ID: "-100123" };
  const { inserts, db } = recordingDb(async () => ({ error: null }));
  const { posts, post } = recordingFetch();
  await reportSkippedV2Range(db, "robinhood", 7, skip, env, post);
  const row = inserts[0]?.row;
  check("a give-up inserts one indexer_skipped_ranges row: chain, range, component v2, the error", inserts.length === 1 && inserts[0].table === "indexer_skipped_ranges" &&
    row.chain_id === 7 && row.from_block === "1001" && row.to_block === "1100" && row.component === "v2" && row.error.includes("missing trie node") && !("healed_at" in row));
  check("and alerts the operator chat (the PROBETS alert path: TELEGRAM_BOT_TOKEN, PROBETS_ALERT_CHAT_ID) with the range and the heal command",
    posts.length === 1 && posts[0].url === "https://api.telegram.org/botTOKEN/sendMessage" && posts[0].body.chat_id === "-100123" &&
    posts[0].body.text.includes("1001–1100") && posts[0].body.text.includes("BACKFILL_FROM_BLOCK=1001 BACKFILL_TO_BLOCK=1100 npm run backfill:v2 -- --apply"));

  const quiet = recordingFetch();
  await reportSkippedV2Range(recordingDb(async () => ({ error: null })).db, "robinhood", 7, skip, {}, quiet.post);
  check("with no alert chat configured nothing is sent (the row is still written)", quiet.posts.length === 0);

  const errs: string[] = [];
  const e0 = console.error;
  console.error = (...a: unknown[]) => { errs.push(a.map(String).join(" ")); };
  const failing = recordingFetch();
  let threw = false;
  try {
    await reportSkippedV2Range(recordingDb(async () => ({ error: { code: "42P01", message: "relation indexer_skipped_ranges does not exist" } })).db, "robinhood", 7, skip, env, failing.post);
    await reportSkippedV2Range({ from: () => { throw new Error("client broken"); } }, "robinhood", 7, skip, env, (async () => { throw new Error("network"); }) as unknown as typeof fetch);
  } catch { threw = true; }
  console.error = e0;
  check("a failed insert or alert is logged and never thrown (the alert still goes out when only the insert failed)", !threw && failing.posts.length === 1 && errs.some((x) => x.includes("could not record skipped blocks 1001–1100")) && errs.some((x) => x.includes("Telegram unreachable")));
}

// ---- Healing: the backfill's update ----
{
  const ops: [string, ...unknown[]][] = [];
  const builder: any = new Proxy({}, {
    get: (_, k: string) => (k === "then" ? (resolve: any) => resolve({ data: [{ id: 1 }, { id: 2 }], error: null }) : (...args: unknown[]) => { ops.push([k, ...args]); return builder; }),
  });
  const healed = await healSkippedRanges({ from: (t: string) => { ops.push(["from", t]); return builder; } }, 7, 1000n, 5000n, new Date("2026-10-09T12:00:00Z"));
  const has = (...op: unknown[]) => ops.some((o) => JSON.stringify(o) === JSON.stringify(op));
  check("healing marks healed_at on this chain's unhealed V2 ranges lying wholly inside the backfilled range",
    healed === 2 && has("from", "indexer_skipped_ranges") && has("update", { healed_at: "2026-10-09T12:00:00.000Z" }) && has("eq", "chain_id", 7) && has("eq", "component", "v2") &&
    has("is", "healed_at", null) && has("gte", "from_block", "1000") && has("lte", "to_block", "5000"), JSON.stringify(ops));
}

// ---- A clean --apply is told apart from one that logged and carried on ----
{
  const builder = (error: unknown): any => new Proxy({}, { get: (_, k: string) => (k === "then" ? (resolve: any) => resolve({ data: null, error }) : () => builder(error)) });
  const e0 = console.error;
  console.error = () => {};
  const bad = supabaseV2Store({ from: () => builder({ message: "boom" }) } as any);
  await bad.insertSwaps([{} as any]);
  await bad.insertBurns([{} as any]);
  const good = supabaseV2Store({ from: () => builder(null) } as any);
  await good.insertSwaps([{} as any]);
  console.error = e0;
  check("the production store counts the writes it logged and carried on past (the backfill only heals after none)", bad.writeErrors() === 2 && good.writeErrors() === 0);
}
console.log(failures === 0 ? "\ningest: all checks passed" : `\ningest: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
