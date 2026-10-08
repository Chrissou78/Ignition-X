// V2 ingestion: one block range of Ignition X V2 activity into the same tables V1 fills. The live indexer
// calls it once per pass for the same [from, to] its V1 sections just covered (indexer.ts, through
// runV2Pass, which is the only place the V2_ENABLED gate is checked), and scripts/backfill-v2.ts calls it
// window by window over history. All chain reading happens here; decode.ts and rows.ts stay pure.
//
// Order inside a range: launches first (a launch's first buy is swapped inside its own launch transaction,
// and every later row needs the launch's database id), then whitelists, swaps with their candles and
// graduation, staking rewards, buy-back burns, stakes, takeovers and finally the launched tokens' own
// Transfers. Every write is idempotent on (tx_hash, log_index) or a natural key (see store.ts), so a
// failed pass that is retried, or a backfill over blocks the live indexer already did, counts nothing twice.

import { decodeEventLog, formatUnits, getAddress, type Abi, type AbiEvent, type Address, type Hex, type Log } from "viem";
import { bucketStartMs, INTERVALS, PROJECT_SUPPLY, tickToPrice } from "../candles.js";
import { scanRange, withRateLimitRetry, type ScanTuning } from "../lib/scanTuning.js";
import { isV2Enabled, V2_CHAINS, v2Abis, type V2ChainConfig } from "./config.js";
import { decodeV2Logs, type V2Event, type V2Known } from "./decode.js";
import { v2Deployments } from "./generated.js";
import { pairToEth, type PricingClient } from "./pricing.js";
import { burnRow, launchRow, stakingRewardRow, swapRow, whitelistRows, type LaunchV2Row, type StakingRewardRow, type SwapV2Row, type WhitelistRow } from "./rows.js";
import { supabaseV2Store, type SpontaneousBurnRow, type V2LaunchRef, type V2Store } from "./store.js";

/** The RPC methods ingestion uses; viem's PublicClient satisfies it. */
export type V2Client = PricingClient & {
  getLogs: (args: any) => Promise<Log[]>;
  getBlock: (args: { blockNumber: bigint }) => Promise<{ timestamp: bigint }>;
  getTransaction: (args: { hash: Hex }) => Promise<{ from: Address }>;
};

export type V2Context = { client: V2Client; store: V2Store; chain: V2ChainConfig; chainDbId: number };

/** What one range handed to the store, by table. The backfill prints these. */
export type V2RangeSummary = {
  launches: number;
  whitelist: number;
  swaps: number;
  candles: number;
  graduation: number;
  stakingRewards: number;
  burns: number;
  stakeDeltas: number;
  transfers: number;
  cto: number;
};

const emptySummary = (): V2RangeSummary => ({
  launches: 0, whitelist: 0, swaps: 0, candles: 0, graduation: 0, stakingRewards: 0, burns: 0, stakeDeltas: 0, transfers: 0, cto: 0,
});

/**
 * How many pool ids go into one PoolManager getLogs (as an OR on topics[1]) and how many addresses into one
 * staking-pool, vault or token getLogs. The PoolManager emits Swap for every V4 pool on the chain; asking
 * for ours by topic keeps the response to our own swaps, and batching keeps each filter a size every
 * provider accepts.
 */
export const ID_BATCH = 50;

/** Every V2 token is minted once, 1,000,000,000 with 18 decimals (v2/contracts/LaunchToken.sol), the same supply candles.ts prices V1 with. */
const TOKEN_DECIMALS = 18;

const ZERO = "0x0000000000000000000000000000000000000000";
// The well-known unspendable address some wallets send to as a manual burn; V1 counts it as a burn too.
const DEAD = getAddress("0x000000000000000000000000000000000000dEaD");

const SWAP_EVENT = (v2Abis.poolManagerSwapEvent as readonly AbiEvent[])[0];
const TRANSFER_EVENT = (v2Abis.erc20 as readonly AbiEvent[]).find((x) => x.type === "event" && x.name === "Transfer")!;

const lower = (a: string) => a.toLowerCase();
const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const byChainOrder = (x: Log, y: Log) =>
  x.blockNumber! < y.blockNumber! ? -1 : x.blockNumber! > y.blockNumber! ? 1 : (x.logIndex ?? 0) - (y.logIndex ?? 0);

/**
 * The live indexer's V2 step. With V2 off for this chain it returns before touching the client or the
 * database, so a V1-only deployment makes exactly the calls it made before V2 existed.
 */
export async function runV2Pass(
  chainId: number,
  deps: { client: V2Client; supabase: Parameters<typeof supabaseV2Store>[0]; chainDbId: number },
  fromBlock: bigint,
  toBlock: bigint,
  env: Record<string, string | undefined> = process.env,
): Promise<V2RangeSummary | null> {
  if (!isV2Enabled(chainId, env)) return null;
  return indexV2Range(
    { client: deps.client, store: supabaseV2Store(deps.supabase), chain: V2_CHAINS[chainId], chainDbId: deps.chainDbId },
    fromBlock,
    toBlock,
  );
}

/**
 * Index V2 activity in [fromBlock, toBlock]. Blocks before the chain's V2 start block hold nothing V2, so
 * the range is clamped to start there: the indexer shares one cursor with V1 and calls this for whatever
 * range V1 just did.
 */
export async function indexV2Range(ctx: V2Context, fromBlock: bigint, toBlock: bigint): Promise<V2RangeSummary> {
  const { client, store, chain, chainDbId } = ctx;
  const summary = emptySummary();
  const from = fromBlock > chain.startBlock ? fromBlock : chain.startBlock;
  if (from > toBlock) return summary;
  const rpc = <T>(fn: () => Promise<T>) => withRateLimitRetry(fn);
  const range = { fromBlock: from, toBlock };

  const blockTimes = new Map<bigint, Promise<Date>>();
  const blockTime = (n: bigint) => {
    let t = blockTimes.get(n);
    if (!t) {
      t = rpc(() => client.getBlock({ blockNumber: n })).then((b) => new Date(Number(b.timestamp) * 1000));
      blockTimes.set(n, t);
    }
    return t;
  };
  const txFroms = new Map<string, Promise<Address>>();
  const txFrom = (hash: Hex) => {
    let t = txFroms.get(hash);
    if (!t) {
      t = rpc(() => client.getTransaction({ hash })).then((tx) => getAddress(tx.from));
      txFroms.set(hash, t);
    }
    return t;
  };

  // --- Launches -------------------------------------------------------------------------------------
  let launches = await store.loadLaunches(chainDbId);
  const core = await rpc(() => client.getLogs({ address: [chain.factory, chain.hook, chain.escrow], ...range }));
  const knownTokens = new Set(launches.map((l) => lower(l.token_address)));
  const none: V2Known = { pools: new Set(), stakingPools: new Map(), vaults: new Map() };
  const fresh = decodeV2Logs(core, none, [chain]).filter((e) => e.kind === "launched" && !knownTokens.has(lower(String(e.args.token))));
  if (fresh.length > 0) {
    const rows: LaunchV2Row[] = [];
    for (const e of fresh) {
      const token = getAddress(String(e.args.token));
      const [name, symbol] = (await Promise.all([
        rpc(() => client.readContract({ address: token, abi: v2Abis.erc20 as Abi, functionName: "name" })),
        rpc(() => client.readContract({ address: token, abi: v2Abis.erc20 as Abi, functionName: "symbol" })),
      ])) as [string, string];
      rows.push(
        launchRow(e, {
          chainDbId,
          blockTime: await blockTime(e.blockNumber),
          pair: await pairInfo(client, chain.chainId, getAddress(String(e.args.pair))),
          name,
          symbol,
        }),
      );
    }
    await store.upsertLaunches(rows);
    summary.launches = rows.length;
    launches = await store.loadLaunches(chainDbId);
  }
  if (launches.length === 0) return summary;

  const byPool = new Map(launches.map((l) => [lower(l.pool_id), l]));
  const byStakingPool = new Map(launches.map((l) => [lower(l.staking_pool_address), l]));
  // A launch whose fees never pay a creator has no vault (the zero address); there is nothing to watch.
  const byVault = new Map(launches.filter((l) => BigInt(l.creator_vault_address) !== 0n).map((l) => [lower(l.creator_vault_address), l]));
  const byToken = new Map(launches.map((l) => [lower(l.token_address), l]));

  // --- Everything else the range holds for these launches ---------------------------------------------
  const receiverLogs: Log[] = [];
  for (const batch of chunks([...byStakingPool.keys(), ...byVault.keys()].map((a) => getAddress(a)), ID_BATCH)) {
    receiverLogs.push(...(await rpc(() => client.getLogs({ address: batch, ...range }))));
  }
  const swapLogs: Log[] = [];
  for (const batch of chunks([...byPool.keys()] as Hex[], ID_BATCH)) {
    swapLogs.push(...(await rpc(() => client.getLogs({ address: chain.poolManager, event: SWAP_EVENT, args: { id: batch }, ...range }))));
  }
  const transferLogs: Log[] = [];
  for (const batch of chunks([...byToken.values()].map((l) => l.token_address), ID_BATCH)) {
    transferLogs.push(...(await rpc(() => client.getLogs({ address: batch, event: TRANSFER_EVENT, ...range }))));
  }

  const known: V2Known = {
    pools: new Set([...byPool.keys()] as Hex[]),
    stakingPools: new Map([...byStakingPool.entries()].map(([a, l]) => [a as Address, BigInt(l.id)])),
    vaults: new Map([...byVault.entries()].map(([a, l]) => [a as Address, BigInt(l.id)])),
  };
  const events = decodeV2Logs([...core, ...receiverLogs, ...swapLogs], known, [chain]);
  const sameTx = new Map<string, V2Event[]>();
  for (const e of events) sameTx.set(e.txHash, [...(sameTx.get(e.txHash) ?? []), e]);
  const launchOfPool = (e: V2Event) => byPool.get(lower(String(e.args.id)));

  // --- Whitelists -------------------------------------------------------------------------------------
  // The hook's WhitelistSet is the canonical list; the launch event repeats it. Both are read so either
  // alone is enough, and the (launch_id, wallet) key makes the overlap harmless.
  const whitelist = new Map<string, WhitelistRow>();
  for (const e of events) {
    if (e.kind !== "whitelist" && e.kind !== "launched") continue;
    const l = launchOfPool(e);
    if (!l) continue;
    for (const r of whitelistRows(e, { launchId: l.id })) whitelist.set(`${r.launch_id}:${lower(r.wallet)}`, r);
  }
  if (whitelist.size > 0) {
    await store.upsertWhitelist([...whitelist.values()]);
    summary.whitelist = whitelist.size;
  }

  // --- Swaps, candles and graduation ------------------------------------------------------------------
  const swaps: { row: SwapV2Row; launch: V2LaunchRef; pairEth: number }[] = [];
  for (const e of events) {
    if (e.kind !== "swap") continue;
    const l = launchOfPool(e);
    if (!l) continue;
    const pairEth = await pairToEth(client, l.pair_currency, e.blockNumber, chain.factory);
    const row = swapRow(e, sameTx.get(e.txHash) ?? [e], {
      chainDbId,
      launchId: l.id,
      tokenIsCurrency0: l.token_is_currency0,
      txFrom: await txFrom(e.txHash),
      blockTime: await blockTime(e.blockNumber),
      pairToEth: pairEth,
      pairDecimals: l.pair_decimals,
      creatorTaxBps: l.creator_tax_bps,
      escrow: chain.escrow,
    });
    swaps.push({ row, launch: l, pairEth });
  }
  if (swaps.length > 0) {
    await store.insertSwaps(swaps.map((s) => s.row));
    summary.swaps = swaps.length;
  }
  for (const { row, launch: l, pairEth } of swaps) {
    // Candles in V1's units (candles.ts): the price is the market cap in ETH, the token's price in its
    // pair (from the tick, decimals-adjusted) times the pair's ETH price times the fixed supply; the
    // volume is the trade's gross pair amount in whole ETH (rows.ts). A buy-back moves the price like
    // V1's fee liquidation does but is not a trade, so it adds neither volume nor a trade.
    const pairPerToken = tickToPrice(row.tick, l.token_is_currency0) * Math.pow(10, TOKEN_DECIMALS - l.pair_decimals);
    const timestampMs = Date.parse(row.timestamp);
    await store.applyCandles({
      chainId: chainDbId,
      launchId: l.id,
      priceEthMcap: pairPerToken * pairEth * PROJECT_SUPPLY,
      volumeEth: row.is_fee_liquidation ? 0 : row.volume_eth,
      tradeCountDelta: row.is_fee_liquidation ? 0 : 1,
      txHash: row.tx_hash,
      logIndex: row.log_index,
      buckets: INTERVALS.map((interval) => ({ interval, bucket_start: new Date(bucketStartMs(timestampMs, interval)).toISOString() })),
    });
    summary.candles++;

    // Sticky graduation, as V1 tracks it: the running pair-side balance of the pool, in ETH. V4's Swap
    // amounts are the swapper's deltas (negative = paid into the pool), so the pool's change is the
    // negation. ETH-paired launches stay exact; other pairs are valued at the swap's block.
    const pairAmount = BigInt(l.token_is_currency0 ? row.amount1 : row.amount0);
    const poolDelta = formatUnits(-pairAmount, l.pair_decimals);
    await store.applyGraduation({
      launchId: l.id,
      ethValueDelta: pairEth === 1 ? poolDelta : String(Number(poolDelta) * pairEth),
      txHash: row.tx_hash,
      logIndex: row.log_index,
    });
    summary.graduation++;
  }

  // --- Staking rewards and buy-back burns -------------------------------------------------------------
  const rewards: StakingRewardRow[] = [];
  const burns: Parameters<V2Store["insertBurns"]>[0] = [];
  for (const e of events) {
    if (e.kind === "rewardNotified") {
      const pool = byStakingPool.get(lower(e.address));
      const vault = byVault.get(lower(e.address));
      const l = pool ?? vault;
      if (!l) continue;
      rewards.push(
        stakingRewardRow(e, {
          chainDbId,
          launchId: l.id,
          blockTime: await blockTime(e.blockNumber),
          pair: { address: l.pair_currency, decimals: l.pair_decimals },
          dest: pool ? 0 : 1,
        }),
      );
    } else if (e.kind === "buyback") {
      const l = launchOfPool(e);
      if (l) burns.push(burnRow(e, { chainDbId, launchId: l.id, blockTime: await blockTime(e.blockNumber) }));
    }
  }

  // --- Stakes and community takeovers -----------------------------------------------------------------
  for (const e of events) {
    if (e.kind === "staked" || e.kind === "unstaked") {
      const l = byStakingPool.get(lower(e.address));
      const amount = e.args.amount as bigint;
      if (!l || amount === 0n) continue;
      await store.applyStakeDelta({
        chainId: chainDbId,
        launchId: l.id,
        wallet: getAddress(String(e.args.account)),
        delta: e.kind === "staked" ? amount : -amount,
        txHash: e.txHash,
        logIndex: e.logIndex,
      });
      summary.stakeDeltas++;
    } else if (e.kind === "cto") {
      const l = launchOfPool(e);
      if (!l) continue;
      await store.setCto(l.id, await blockTime(e.blockNumber));
      summary.cto++;
    }
  }

  // --- Launched-token Transfers: the holder ledger and spontaneous burns --------------------------------
  // The same ledger V1 keeps (apply_token_transfer on every non-zero Transfer); get_token_holders leaves
  // the PoolManager and the launch's staking pool out of the holder list at read time, as it leaves out a
  // V1 pool. A Transfer to the zero or dead address is a holder's own burn, except the escrow's: that is
  // the buy-back's burn, already recorded from BoughtBackAndBurned above, and recording its Transfer too
  // would count it twice.
  const escrow = getAddress(chain.escrow);
  for (const log of transferLogs.sort(byChainOrder)) {
    if (log.blockNumber === null || log.transactionHash === null || log.logIndex === null) continue;
    const l = byToken.get(lower(log.address));
    if (!l) continue;
    let args: { from: Address; to: Address; value: bigint };
    try {
      args = decodeEventLog({ abi: [TRANSFER_EVENT], data: log.data, topics: log.topics as [Hex, ...Hex[]] }).args as unknown as typeof args;
    } catch {
      continue;
    }
    if (args.value === 0n) continue;
    const fromAddr = getAddress(args.from);
    const toAddr = getAddress(args.to);
    await store.applyTokenTransfer({
      chainId: chainDbId,
      launchId: l.id,
      tokenAddress: getAddress(log.address),
      from: fromAddr,
      to: toAddr,
      value: args.value,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
    });
    summary.transfers++;
    if ((toAddr !== ZERO && toAddr !== DEAD) || fromAddr === escrow) continue;
    const burn: SpontaneousBurnRow = {
      chain_id: chainDbId,
      launch_id: l.id,
      burner: fromAddr,
      amount: args.value.toString(),
      tx_hash: log.transactionHash,
      log_index: log.logIndex,
      block_number: log.blockNumber.toString(),
      timestamp: (await blockTime(log.blockNumber)).toISOString(),
      source: "spontaneous",
      fee_locker_position_id: null,
      claim_tx_hash: null,
    };
    burns.push(burn);
  }

  if (rewards.length > 0) {
    await store.insertStakingRewards(rewards);
    summary.stakingRewards = rewards.length;
  }
  if (burns.length > 0) {
    await store.insertBurns(burns);
    summary.burns = burns.length;
  }
  return summary;
}

/**
 * A pair's symbol and decimals: from the generated deployment record when it lists the pair (no RPC),
 * otherwise from the token itself. Native ETH is the zero address.
 */
async function pairInfo(client: V2Client, chainId: number, pair: Address): Promise<{ symbol: string; decimals: number }> {
  const listed = (v2Deployments as Record<number, { pairs: readonly { address: string; symbol: string; decimals: number }[] }>)[chainId]?.pairs.find(
    (p) => lower(p.address) === lower(pair),
  );
  if (listed) return { symbol: listed.symbol, decimals: listed.decimals };
  if (BigInt(pair) === 0n) return { symbol: "ETH", decimals: 18 };
  const [symbol, decimals] = (await Promise.all([
    withRateLimitRetry(() => client.readContract({ address: pair, abi: v2Abis.erc20 as Abi, functionName: "symbol" })),
    withRateLimitRetry(() => client.readContract({ address: pair, abi: v2Abis.erc20 as Abi, functionName: "decimals" })),
  ])) as [string, number | bigint];
  return { symbol, decimals: Number(decimals) };
}

/**
 * The backfill: indexV2Range over [fromBlock, toBlock] in windows that follow lib/scanTuning.ts (the
 * window shrinks when a provider rejects its span, and rate limits are retried), summed per table.
 */
export async function backfillV2(
  ctx: V2Context,
  fromBlock: bigint,
  toBlock: bigint,
  tuning: ScanTuning,
  onProgress?: (at: bigint, window: bigint) => void,
): Promise<V2RangeSummary> {
  const total = emptySummary();
  const start = fromBlock > ctx.chain.startBlock ? fromBlock : ctx.chain.startBlock;
  await scanRange(
    start,
    toBlock,
    tuning,
    async (a, b) => {
      const s = await indexV2Range(ctx, a, b);
      for (const k of Object.keys(total) as (keyof V2RangeSummary)[]) total[k] += s[k];
    },
    onProgress,
  );
  return total;
}
