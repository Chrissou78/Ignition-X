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
import { bucketStartMs, INTERVALS, tickToPrice } from "../candles.js";
import { scanRange, sleep, withRateLimitRetry, type ScanTuning } from "../lib/scanTuning.js";
import { isV2Enabled, V2_CHAINS, v2Abis, type V2ChainConfig } from "./config.js";
import { decodeV2Logs, type V2Event, type V2Known } from "./decode.js";
import { v2Deployments } from "./generated.js";
import { isPermanentPrunedStateError, pairToEth, pairToEthTwap, type PricingClient } from "./pricing.js";
import {
  burnRow, DEFAULT_TICK_SPACING, launchRow, stakingRewardRow, swapRow, tickSpacingFromPoolKey, whitelistRows,
  type LaunchV2Row, type PoolKeyRead, type StakingRewardRow, type SwapV2Row, type WhitelistRow,
} from "./rows.js";
import { graduationThreshold, supabaseV2Store, type SpontaneousBurnRow, type V2LaunchRef, type V2Store } from "./store.js";
import { healCommand, type SkippedRange } from "./skipped.js";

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
  /** Swaps of a pair with no usable ETH price at their block: recorded, but no candle (see pricing.ts). */
  unpriced: number;
};

const emptySummary = (): V2RangeSummary => ({
  launches: 0, whitelist: 0, swaps: 0, candles: 0, graduation: 0, stakingRewards: 0, burns: 0, stakeDeltas: 0, transfers: 0, cto: 0, unpriced: 0,
});

/**
 * How many pool ids go into one PoolManager getLogs (as an OR on topics[1]) and how many addresses into one
 * staking-pool, vault or token getLogs. The PoolManager emits Swap for every V4 pool on the chain; asking
 * for ours by topic keeps the response to our own swaps, and batching keeps each filter a size every
 * provider accepts.
 */
export const ID_BATCH = 50;

// Every V2 token is minted once with the factory's TOTAL_SUPPLY (a contract constant), so it is read once
// per factory for the life of the process.
const supplies = new Map<string, Promise<bigint>>();
function totalSupply(client: V2Client, factory: Address): Promise<bigint> {
  const key = factory.toLowerCase();
  let p = supplies.get(key);
  if (!p) {
    p = withRateLimitRetry(() => client.readContract({ address: factory, abi: v2Abis.factory as Abi, functionName: "TOTAL_SUPPLY" })).then((v) => BigInt(v as bigint));
    supplies.set(key, p);
    p.catch(() => supplies.delete(key));
  }
  return p;
}

/**
 * When the live indexer gives up on V2 for a range and lets the cursor advance. V1 and V2 share one cursor,
 * so a V2 failure that never clears (V2 enabled before its migration, a write the database keeps
 * rejecting, a node without the state a read needs) would otherwise stop V1 indexing on that chain for
 * good, as V1's fee-mode resolve is capped for the same reason (FEE_MODE_MAX_ATTEMPTS in indexer.ts).
 *
 * Both conditions must hold, so only a failure that PERSISTS is given up on: at least V2_MAX_ATTEMPTS
 * consecutive failed passes on the same fromBlock, AND at least V2_GIVE_UP_AFTER_MS since the first of
 * them. The count alone would give up after three 8-second polls, and a routine blip near the head (a
 * load-balanced RPC whose lagging backend answers "header not found" for a block another backend just
 * reported) would then drop that range's swaps, candles and sticky graduation. Ten minutes of retries
 * outlasts such blips; V1 waits for that long at most, then carries on.
 *
 * One failure is given up on at once: a node refusing a read because it no longer has that block's state
 * (isPermanentPrunedStateError). Retrying the same block can never succeed, and after a long downtime every
 * range holding a USDG or cbBTC swap (valued with reads at the swap's block) would otherwise hold V1 back for
 * ten minutes each. The range is recorded and alerted like any other give-up, for the backfill on an archive
 * endpoint to heal.
 */
export const V2_MAX_ATTEMPTS = 3;
export const V2_GIVE_UP_AFTER_MS = 10 * 60 * 1000;
export type V2PassFailures = Map<string, { fromBlock: bigint; count: number; firstFailedAt: number }>;

/**
 * Runs one V2 pass for the live indexer under that rule. A failure is rethrown (so the pass, every write
 * of which is idempotent, is retried from the same cursor) until it has persisted; then it is logged
 * loudly with the range, the error and the exact backfill command, handed to `onGiveUp` (the indexer
 * records it in public.indexer_skipped_ranges and alerts the operator; see skipped.ts), and swallowed, so
 * V1 checkpoints and carries on. Nothing is lost for good: `backfill:v2` over that range heals it. A
 * failing `onGiveUp` is logged and ignored. The count is in memory only, like the fee-mode count: a
 * restart starts it again.
 */
export async function guardV2Pass<T>(
  failures: V2PassFailures,
  slug: string,
  fromBlock: bigint,
  toBlock: bigint,
  pass: () => Promise<T>,
  opts: { now?: () => number; onGiveUp?: (skip: SkippedRange) => Promise<void> } = {},
): Promise<T | null> {
  const now = opts.now ?? Date.now;
  try {
    const result = await pass();
    failures.delete(slug);
    return result;
  } catch (err) {
    const t = now();
    const prev = failures.get(slug);
    const entry = prev && prev.fromBlock === fromBlock ? { ...prev, count: prev.count + 1 } : { fromBlock, count: 1, firstFailedAt: t };
    failures.set(slug, entry);
    const failingFor = t - entry.firstFailedAt;
    const pruned = isPermanentPrunedStateError(err);
    if (!pruned && (entry.count < V2_MAX_ATTEMPTS || failingFor < V2_GIVE_UP_AFTER_MS)) {
      console.error(
        `[${slug}] V2 pass failed on blocks ${fromBlock}–${toBlock} (attempt ${entry.count}, failing for ${Math.round(failingFor / 1000)} s; ` +
          `V2 is given up on for this range after ${V2_MAX_ATTEMPTS} attempts and ${V2_GIVE_UP_AFTER_MS / 60_000} minutes); retrying the pass:`,
        err,
      );
      throw err;
    }
    failures.delete(slug);
    const why = pruned
      ? `at once: the node no longer has the state of a block in it (pruned; retrying cannot help, the backfill needs an archive endpoint)`
      : `after ${entry.count} attempts over ${Math.round(failingFor / 60_000)} minutes`;
    console.error(
      `[${slug}] V2: GIVING UP on blocks ${fromBlock}–${toBlock} ${why}; ` +
        `the cursor advances so V1 keeps indexing, and V2 rows for this range may be missing. Every V2 write is idempotent: heal it with ` +
        `"${healCommand(fromBlock, toBlock)}" once the cause is fixed. Last error:`,
      err,
    );
    try {
      await opts.onGiveUp?.({ fromBlock, toBlock, error: err });
    } catch (hookErr) {
      console.error(`[${slug}] V2: recording the skipped range failed (ignored):`, hookErr);
    }
    return null;
  }
}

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
          tickSpacing: await poolTickSpacing(client, chain.hook, String(e.args.id)),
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
  const swaps: { row: SwapV2Row; launch: V2LaunchRef; spot: number | null; twap: number | null }[] = [];
  for (const e of events) {
    if (e.kind !== "swap") continue;
    const l = launchOfPool(e);
    if (!l) continue;
    const spot = await rpc(() => pairToEth(client, l.pair_currency, e.blockNumber, chain.factory));
    const twap = await rpc(() => pairToEthTwap(client, l.pair_currency, e.blockNumber, chain.factory));
    const row = swapRow(e, sameTx.get(e.txHash) ?? [e], {
      chainDbId,
      launchId: l.id,
      tokenIsCurrency0: l.token_is_currency0,
      txFrom: await txFrom(e.txHash),
      blockTime: await blockTime(e.blockNumber),
      pairToEth: spot,
      pairDecimals: l.pair_decimals,
      creatorTaxBps: l.creator_tax_bps,
      escrow: chain.escrow,
    });
    swaps.push({ row, launch: l, spot, twap });
  }
  if (swaps.length > 0) {
    await store.insertSwaps(swaps.map((s) => s.row));
    summary.swaps = swaps.length;
  }
  // The launched token's whole supply in raw units, read from the factory (LaunchFactoryV2.TOTAL_SUPPLY,
  // which every V2 token is minted with) rather than typed here. Only needed once there is a swap.
  const supply = swaps.length > 0 ? await totalSupply(client, chain.factory) : 0n;
  for (const { row, launch: l, spot, twap } of swaps) {
    // Candles in V1's units (candles.ts): the price is the market cap in ETH, i.e. the token's price in
    // raw pair per raw token (from the tick) times the raw supply, in whole pair tokens, times the pair's
    // spot ETH price; the volume is the trade's gross pair amount in whole ETH (rows.ts). A buy-back moves
    // the price like V1's fee liquidation does but is not a trade, so it adds neither volume nor a trade.
    // A swap of an unpriced pair (pricing.ts) is recorded above but moves no candle: a candle without an
    // ETH price would be a wrong candle.
    if (spot === null) {
      summary.unpriced++;
    } else {
      const rawPairPerRawToken = tickToPrice(row.tick, l.token_is_currency0);
      const timestampMs = Date.parse(row.timestamp);
      await store.applyCandles({
        chainId: chainDbId,
        launchId: l.id,
        priceEthMcap: rawPairPerRawToken * (Number(supply) / Math.pow(10, l.pair_decimals)) * spot,
        volumeEth: row.is_fee_liquidation ? 0 : row.volume_eth ?? 0,
        tradeCountDelta: row.is_fee_liquidation ? 0 : 1,
        txHash: row.tx_hash,
        logIndex: row.log_index,
        buckets: INTERVALS.map((interval) => ({ interval, bucket_start: new Date(bucketStartMs(timestampMs, interval)).toISOString() })),
      });
      summary.candles++;
    }

    // Sticky graduation, as V1 tracks it: the running pair-side balance of the pool, in ETH. V4's Swap
    // amounts are the swapper's deltas (negative = paid into the pool), so the pool's change is the
    // negation. ETH-paired launches stay exact. Other pairs are valued with the reference pool's short
    // TWAP, never its spot price: graduation is sticky and PROBETS markets settle on it, so one pushed
    // block of a reference pool must not be able to graduate a launch. Without a usable TWAP (a thin or
    // too-young reference pool, or none) the swap does not move the total.
    if (twap !== null) {
      const pairAmount = BigInt(l.token_is_currency0 ? row.amount1 : row.amount0);
      const poolDelta = formatUnits(-pairAmount, l.pair_decimals);
      await store.applyGraduation({
        launchId: l.id,
        ethValueDelta: BigInt(l.pair_currency) === 0n ? poolDelta : String(Number(poolDelta) * twap),
        threshold: graduationThreshold(chain.chainId),
        txHash: row.tx_hash,
        logIndex: row.log_index,
      });
      summary.graduation++;
    }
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
 * A new launch's tick spacing from the hook's own record of its pool key, read once when the launch is first
 * stored (the key never changes, so the latest block serves and no archive state is needed). The site builds
 * the pool key for every swap and stake from this column, so it should be the chain's, not an assumption.
 * A read that fails, or a key that does not hash back to the pool id, is logged and the known spacing
 * (DEFAULT_TICK_SPACING) is kept: the launch is still indexed, and the site refuses to send a write whose key
 * does not hash to the row's pool id, so a wrong spacing can never route a trade to another pool.
 */
async function poolTickSpacing(client: V2Client, hook: Address, poolId: string): Promise<number> {
  try {
    const key = (await withRateLimitRetry(() =>
      client.readContract({ address: hook, abi: v2Abis.hook as Abi, functionName: "poolKey", args: [poolId as Hex] }),
    )) as PoolKeyRead;
    const r = tickSpacingFromPoolKey(key, poolId);
    if ("tickSpacing" in r) return r.tickSpacing;
    console.warn(`V2: ${r.error}; keeping tick spacing ${DEFAULT_TICK_SPACING} for this launch.`);
  } catch (err) {
    console.warn(`V2: reading hook.poolKey(${poolId}) failed; keeping tick spacing ${DEFAULT_TICK_SPACING} for this launch:`, err);
  }
  return DEFAULT_TICK_SPACING;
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
      addSummary(total, await indexV2Range(ctx, a, b));
    },
    onProgress,
  );
  return total;
}

function addSummary(total: V2RangeSummary, s: V2RangeSummary): void {
  for (const k of Object.keys(total) as (keyof V2RangeSummary)[]) total[k] += s[k];
}

/**
 * How many times the backfill re-reads the cursor after its range, and how long it waits before each read.
 * Two rounds close the gap described at backfillV2UntilCaughtUp; the third is margin for a slow live pass.
 * Each round's range is only the blocks the live indexer did meanwhile, so a round takes seconds.
 */
export const BACKFILL_CATCHUP_ROUNDS = 3;
export const BACKFILL_SETTLE_MS = 15_000;
/** Upper bound on BACKFILL_CATCHUP_ROUNDS from the environment, so a typo cannot make the run endless. */
export const BACKFILL_MAX_CATCHUP_ROUNDS = 20;

export type V2CatchUpResult = {
  total: V2RangeSummary;
  /** The last block the run covered: toBlock, or the cursor the last round read. */
  coveredTo: bigint;
  /** The ranges the rounds added after [fromBlock, toBlock], in order. */
  extensions: { from: bigint; to: bigint }[];
};

/**
 * The backfill, then catch-up rounds up to the live indexer's moving cursor.
 *
 * Why the rounds exist: the live V2 pass only knows the launches already in the database (or launched inside
 * its own range). While the backfill walks history it is writing launches the live indexer has never heard of,
 * and every live pass that ran in the meantime skipped those launches' swaps, transfers, stakes and rewards in
 * its blocks, without an error and without an indexer_skipped_ranges row. The backfill's own range stops at the
 * cursor it read when it started, so those live passes' blocks would be covered by nobody: silent gaps in
 * swaps, candles, holders and stakes.
 *
 * So after its range the backfill waits `settleMs` (so a live pass in flight can checkpoint), re-reads the
 * cursor and backfills the blocks the live indexer did meanwhile, `rounds` times. The first round covers every
 * live pass that ran while the backfill walked; the second covers the one pass that may have been in flight
 * when the first round read the cursor. Every live pass that starts after that knows all the launches and
 * covers them itself. A round whose cursor has not moved adds nothing. Every write is idempotent, so the
 * overlap with what the live indexer did write costs nothing but reads.
 */
export async function backfillV2UntilCaughtUp(
  ctx: V2Context,
  fromBlock: bigint,
  toBlock: bigint,
  tuning: ScanTuning,
  opts: {
    readCursor: () => Promise<bigint>;
    rounds?: number;
    settleMs?: number;
    onProgress?: (at: bigint, window: bigint) => void;
    onExtend?: (round: number, from: bigint, to: bigint) => void;
    onRound?: (round: number, cursor: bigint, coveredTo: bigint) => void;
  },
): Promise<V2CatchUpResult> {
  const rounds = Math.min(Math.max(0, Math.floor(opts.rounds ?? BACKFILL_CATCHUP_ROUNDS)), BACKFILL_MAX_CATCHUP_ROUNDS);
  const settleMs = opts.settleMs ?? BACKFILL_SETTLE_MS;
  const total = await backfillV2(ctx, fromBlock, toBlock, tuning, opts.onProgress);
  let coveredTo = toBlock;
  const extensions: { from: bigint; to: bigint }[] = [];
  for (let round = 1; round <= rounds; round++) {
    await sleep(settleMs);
    const cursor = await opts.readCursor();
    opts.onRound?.(round, cursor, coveredTo);
    if (cursor <= coveredTo) continue;
    const from = coveredTo + 1n;
    opts.onExtend?.(round, from, cursor);
    addSummary(total, await backfillV2(ctx, from, cursor, tuning, opts.onProgress));
    extensions.push({ from, to: cursor });
    coveredTo = cursor;
  }
  return { total, coveredTo, extensions };
}
