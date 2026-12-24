// Building the database rows for V2 events: pure functions from a decoded event (decode.ts) and a little
// context the indexer has already fetched (block time, the transaction's sender, the launch's database id,
// the pair's symbol and decimals) to the exact column sets migrations/2026-10-09-v2-launches.sql and the
// production tables define. No RPC and no database here, so the recorded fork scenario tests all of it.
//
// Addresses are written checksummed, as the V1 indexer writes them (token_address, creator, wallet,
// sender, staking_pool_address); the pool id is the lower-case bytes32 hex the chain emits.
//
// ---------------------------------------------------------------------------------------------------------
// Are the PoolManager's Swap amounts net or gross of the hook's fee? Established on the fork scenario
// (fixtures/fork-scenario.json), against the router input and the hook's FeeTaken parts of the same
// transaction. It depends on the direction:
//
//   A buy (the pair is paid in) is NET. Launch A, 0.01 ETH exact-in through the Universal Router, fee 2%
//   (1% base split 0.5% platform / 0.5% base destination, plus the 1% creator tax): the Swap event says
//   amount0 = -9,800,000,000,000,000 wei, FeeTaken says platform 50e12 + baseDest 50e12 + tax 100e12 =
//   200e12 wei, and 9,800e12 + 200e12 = 10,000e12 = the router input. The fee is taken from the specified
//   (input) side in beforeSwap, so the pool only ever saw the rest. The same holds for USDG (100 USDG in:
//   Swap -99.000000, fee 0.5 + 0.5) and cbBTC (1,000,000 units in: Swap -990,000, fee 5,000 + 5,000).
//
//   A sell (the pair is paid out) is GROSS. Launch A, 21,207,263,684,397,188,922,466,737 tokens sold: the
//   Swap event says amount0 = +25,045,913,679,411,318 wei, the fee parts sum to 500,918,273,588,226 wei,
//   which is exactly floor(2% of the event amount). The fee is taken from the pool's output in afterSwap,
//   after the event amount was fixed, so the seller receives the event amount less the fee.
//
// The direction decides it, not the swap shape and not which callback took the fee. The Swap event carries
// the pool's own delta, emitted inside the pool's swap before afterSwap runs; whatever the hook takes, in
// beforeSwap or afterSwap, is applied to the caller's delta afterwards (v4-core PoolManager.swap and
// Hooks.afterSwap). So for a buy the pool received the net amount and the trader paid that plus the fee,
// and for a sell the pool paid out the gross amount and the trader got that less the fee. This also holds
// for the exact-out shapes: an exact-out sell's afterSwap check is `pairDelta == amountSpecified + fee`
// (the pool pays out the amount asked for plus the fee, so the event is gross), and an exact-out buy's fee
// is feeOnNet(poolIn) (the pool's input is the net, so the event is net).
// So gross = |pair amount| + fee total for a buy (the pair is paid in) and |pair amount| for a sell.
// volume_eth uses that gross amount. The launched-token side is the pool's own amount in every case; the
// snipe tax comes out of the buyer's tokens after the event (SnipeTaxTaken.tokens is 66% of the event's
// token amount in the second after launch).
//
// A protocol buy-back (the escrow swapping pair for the launched token, then burning it) pays no hook fee,
// so there is no FeeTaken for it and its amount is exact in both directions.
// ---------------------------------------------------------------------------------------------------------

import { encodeAbiParameters, formatUnits, getAddress, keccak256, type Address } from "viem";
import type { V2Event } from "./decode.js";

type Hex = `0x${string}`;

/** The hook's `Dest` enum (v2/contracts/interfaces/IIgnitionXHook.sol), as the generated ABI types it. */
export const DEST = { Stakers: 0, Creator: 1, Burn: 2 } as const;

/**
 * Every V2 pool is created with tick spacing 200 (LaunchFactoryV2 reads it from the pair's config and the
 * pair allowlist only ever registers 200); TokenLaunchedV2 does not carry it. Ingestion reads the real key
 * from `hook.poolKey(id)` once per new launch (tickSpacingFromPoolKey below) and falls back to this only
 * when that read fails or does not hash to the launch's pool id.
 */
export const DEFAULT_TICK_SPACING = 200;

/** A V4 PoolKey as `hook.poolKey(id)` returns it. */
export type PoolKeyRead = { currency0: string; currency1: string; fee: number | bigint; tickSpacing: number | bigint; hooks: string };

const POOL_KEY_TUPLE = [
  {
    type: "tuple",
    components: [
      { name: "currency0", type: "address" },
      { name: "currency1", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "tickSpacing", type: "int24" },
      { name: "hooks", type: "address" },
    ],
  },
] as const;

/** A V4 pool id: keccak256 of the ABI-encoded key (v4-core PoolIdLibrary.toId), lower-case as the chain emits it. */
export function v4PoolId(key: PoolKeyRead): Hex {
  return keccak256(
    encodeAbiParameters(POOL_KEY_TUPLE, [
      {
        currency0: getAddress(key.currency0),
        currency1: getAddress(key.currency1),
        fee: Number(key.fee),
        tickSpacing: Number(key.tickSpacing),
        hooks: getAddress(key.hooks),
      },
    ]),
  ).toLowerCase() as Hex;
}

/**
 * The tick spacing of a launch's pool from the key the hook returned for its pool id, but only when that key
 * really is the pool's: it must hash back to the pool id the launch event named. A key that does not (a hook
 * that does not know the id answers an empty key) is refused with the reason, and the caller keeps the default.
 */
export function tickSpacingFromPoolKey(key: PoolKeyRead, poolId: string): { tickSpacing: number } | { error: string } {
  const id = v4PoolId(key);
  if (id !== poolId.toLowerCase()) return { error: `hook.poolKey(${poolId}) hashes to ${id}, not to the pool id` };
  const spacing = Number(key.tickSpacing);
  if (!Number.isInteger(spacing) || spacing <= 0) return { error: `hook.poolKey(${poolId}) has tick spacing ${spacing}` };
  return { tickSpacing: spacing };
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const iso = (d: Date) => d.toISOString();
const str = (v: unknown) => (v as bigint).toString();
const abs = (v: bigint) => (v < 0n ? -v : v);
const BPS = 10_000n;

// ---------------------------------------------------------------------------------------------------------
// Launches
// ---------------------------------------------------------------------------------------------------------

export type LaunchV2Row = {
  chain_id: number;
  // V1 columns every launch row carries. position_id, nft_token_id and pool_address are null for V2: a V4
  // pool has no pool contract and no position NFT, and the V4 pool id below is its identity.
  position_id: null;
  token_address: Address;
  pool_address: null;
  creator: Address;
  name: string;
  symbol: string;
  nft_token_id: null;
  tx_hash: Hex;
  block_number: string;
  timestamp: string;
  /** V1's name for "the launched token is the pool's token0"; for V2 it is the same value as token_is_currency0. */
  project_token_is_token0: boolean;
  fee_mode: "stakers" | "creator" | null;
  // The V2 columns.
  version: 2;
  pool_id: Hex;
  pair_currency: Address;
  pair_symbol: string;
  pair_decimals: number;
  token_is_currency0: boolean;
  tick_spacing: number;
  range_tick_lower: number;
  range_tick_upper: number;
  oracle_mean_tick: number;
  creator_tax_bps: number;
  base_dest: number;
  tax_dest: number;
  stealth_until: string;
  staking_pool_address: Address;
  creator_vault_address: Address;
  first_buy_amount: string;
  first_buy_tokens_out: string;
};

export function launchRow(
  e: V2Event,
  ctx: {
    chainDbId: number;
    blockTime: Date;
    pair: { symbol: string; decimals: number };
    name: string;
    symbol: string;
    tickSpacing?: number;
  },
): LaunchV2Row {
  const a = e.args;
  const token = getAddress(a.token as string);
  const pair = getAddress(a.pair as string);
  // The factory's own rule: native ETH is the zero address and always sorts first, so the token is
  // currency1 there; against an ERC-20 pair the lower address is currency0.
  const tokenIsCurrency0 = BigInt(token) < BigInt(pair);
  const baseDest = Number(a.baseDest);
  return {
    chain_id: ctx.chainDbId,
    position_id: null,
    token_address: token,
    pool_address: null,
    creator: getAddress(a.creator as string),
    name: ctx.name,
    symbol: ctx.symbol,
    nft_token_id: null,
    tx_hash: e.txHash,
    block_number: e.blockNumber.toString(),
    timestamp: iso(ctx.blockTime),
    project_token_is_token0: tokenIsCurrency0,
    fee_mode: baseDest === DEST.Stakers ? "stakers" : baseDest === DEST.Creator ? "creator" : null,
    version: 2,
    pool_id: String(a.id).toLowerCase() as Hex,
    pair_currency: pair,
    pair_symbol: ctx.pair.symbol,
    pair_decimals: ctx.pair.decimals,
    token_is_currency0: tokenIsCurrency0,
    tick_spacing: ctx.tickSpacing ?? DEFAULT_TICK_SPACING,
    range_tick_lower: Number(a.tickLower),
    range_tick_upper: Number(a.tickUpper),
    oracle_mean_tick: Number(a.meanTick),
    creator_tax_bps: Number(a.creatorTaxBps),
    base_dest: baseDest,
    tax_dest: Number(a.taxDest),
    stealth_until: iso(new Date(ctx.blockTime.getTime() + Number(a.stealthMinutes) * 60_000)),
    staking_pool_address: getAddress(a.stakingPool as string),
    creator_vault_address: getAddress(a.creatorVault as string),
    first_buy_amount: str(a.firstBuyAmount),
    first_buy_tokens_out: str(a.firstBuyTokensOut),
  };
}

// ---------------------------------------------------------------------------------------------------------
// Whitelist
// ---------------------------------------------------------------------------------------------------------

export type WhitelistRow = { launch_id: number | bigint; wallet: Address };

/**
 * The launch_whitelist rows of a `whitelist` event (the hook's canonical record) or of a `launched` event
 * (which repeats the same list). Both are idempotent against the (launch_id, wallet) primary key.
 */
export function whitelistRows(e: V2Event, ctx: { launchId: number | bigint }): WhitelistRow[] {
  const wallets = (e.args.wallets ?? e.args.whitelist ?? []) as string[];
  return [...new Set(wallets.map((w) => getAddress(w)))].map((wallet) => ({ launch_id: ctx.launchId, wallet }));
}

// ---------------------------------------------------------------------------------------------------------
// Swaps
// ---------------------------------------------------------------------------------------------------------

export type SwapV2Row = {
  chain_id: number;
  launch_id: number | bigint;
  /** Null for V2: there is no pool contract; pool_id is the identity. */
  pool_address: null;
  pool_id: Hex;
  /** The swapper as the PoolManager sees it: the Universal Router (or the escrow, for a buy-back). */
  sender: Address;
  /** V4's Swap event names no recipient. */
  recipient: null;
  /** The transaction's sender, the trader; null for a protocol buy-back, as V1 leaves it for fee liquidations. */
  wallet: Address | null;
  is_fee_liquidation: boolean;
  amount0: string;
  amount1: string;
  sqrt_price_x96: string;
  tick: number;
  tx_hash: Hex;
  log_index: number;
  block_number: string;
  timestamp: string;
  fee_platform: string | null;
  fee_base: string | null;
  fee_tax: string | null;
  snipe_tax_tokens: string | null;
  /** Gross pair amount (see the finding at the top) times the pair's ETH price; null when the pair had no usable ETH price at that block. */
  volume_eth: number | null;
};

const poolOf = (e: V2Event) => String(e.args.id).toLowerCase();

/**
 * The fee and snipe events of the hook that belong to `swap` among the same transaction's events, found by
 * position, because a transaction can swap the same pool more than once (a router multicall, or a trade
 * followed by the escrow's buy-back) and the hook's logs sit a variable distance from their Swap (an
 * afterSwap fee is preceded by the ERC-6909 mint's Transfer), so log-index distance misassigns them.
 *
 * V4 runs beforeSwap, then the pool's swap (which emits Swap), then afterSwap, and IgnitionXHook takes
 * its fee in one or the other by the swap's shape (see "Swaps" in IgnitionXHook.sol): before the Swap for
 * an exact-in buy and an exact-out sell, after it for an exact-out buy and an exact-in sell. A snipe tax is
 * always afterSwap. So:
 *  - a snipe belongs to the nearest preceding Swap of its pool;
 *  - a fee before the first Swap of its pool can only be a beforeSwap fee, and after the last only an
 *    afterSwap fee;
 *  - a fee between two Swaps is either the preceding one's afterSwap fee or the following one's beforeSwap
 *    fee. It is the preceding one's only if that Swap has no fee yet and the fee is exactly what the hook
 *    would have charged it in afterSwap: floor(|pair amount| * bps / 1e4) for a sell (the pair was paid out)
 *    and ceil(|pair amount| * bps / (1e4 - bps)) for a buy (paid in), bps = 100 + the launch's creator tax.
 *    Otherwise it is the following Swap's. A trade so small that its fee floors to zero has an expected fee
 *    that no real fee equals, so it never takes a neighbour's.
 *
 * The escrow's swaps are buy-backs; the hook never charges the escrow, so they are left out of the pairing,
 * which is what lets a trade and a buy-back share a transaction.
 */
function ownEvents(
  swap: V2Event,
  sameTx: V2Event[],
  escrows: Set<string>,
  pairAmountOf: (e: V2Event) => bigint,
  bps: bigint,
): { fee: V2Event | undefined; snipes: V2Event[] } {
  const id = poolOf(swap);
  const isSwap = (e: V2Event) => e.kind === "swap" && !escrows.has(String(e.args.sender).toLowerCase());
  const ordered = sameTx
    .filter((e) => (isSwap(e) || e.kind === "fee" || e.kind === "snipe") && poolOf(e) === id)
    .sort((x, y) => x.logIndex - y.logIndex);
  const same = (x: V2Event | undefined) => x !== undefined && x.txHash === swap.txHash && x.logIndex === swap.logIndex;
  const afterSwapFee = (s: V2Event) => {
    const p = pairAmountOf(s);
    return p > 0n ? (p * bps) / BPS : (-p * bps + (BPS - bps) - 1n) / (BPS - bps);
  };
  const feeTotal = (e: V2Event) => (e.args.platform as bigint) + (e.args.baseDest as bigint) + (e.args.tax as bigint);

  const snipes: V2Event[] = [];
  const feeOf = new Map<V2Event, V2Event>(); // swap -> its fee
  let previous: V2Event | undefined;
  ordered.forEach((e, i) => {
    if (isSwap(e)) { previous = e; return; }
    if (e.kind === "snipe") {
      if (same(previous)) snipes.push(e);
      return;
    }
    const next = ordered.slice(i + 1).find(isSwap);
    const previousFree = previous !== undefined && !feeOf.has(previous);
    // With no following Swap the fee can only be the preceding one's, whatever its amount.
    const toPrevious = previousFree && (next === undefined || feeTotal(e) === afterSwapFee(previous!));
    const owner = toPrevious ? previous : next;
    if (owner && !feeOf.has(owner)) feeOf.set(owner, e);
  });
  let fee: V2Event | undefined;
  for (const [s, e] of feeOf) if (same(s)) fee = e;
  return { fee, snipes };
}

export function swapRow(
  swap: V2Event,
  sameTx: V2Event[],
  ctx: {
    chainDbId: number;
    launchId: number | bigint;
    tokenIsCurrency0: boolean;
    txFrom: Address;
    blockTime: Date;
    /** ETH per whole unit of the pair token (1 for native ETH); null when it is unpriced at that block (see pricing.ts). */
    pairToEth: number | null;
    pairDecimals: number;
    /** The launch's creator tax (TokenLaunchedV2.creatorTaxBps), which sets the hook's fee rate with the 1% base. */
    creatorTaxBps: number;
    /** The chain's FeeEscrowV2: its swaps are protocol buy-backs, with or without a BoughtBackAndBurned event. */
    escrow: Address;
  },
): SwapV2Row {
  const a = swap.args;
  const amount0 = a.amount0 as bigint;
  const amount1 = a.amount1 as bigint;
  const pairAmount = ctx.tokenIsCurrency0 ? amount1 : amount0;

  // The escrow swaps the pair for the launched token to burn it; that is the protocol, not a trader. The
  // escrow returns without an event when a buy-back paid nothing, so its swaps are recognised by sender.
  const escrows = new Set([ctx.escrow, ...sameTx.filter((e) => e.kind === "buyback").map((e) => e.address)].map((x) => x.toLowerCase()));
  const isBuyback = escrows.has(String(a.sender).toLowerCase());

  const pairAmountOf = (e: V2Event) => (ctx.tokenIsCurrency0 ? (e.args.amount1 as bigint) : (e.args.amount0 as bigint));
  const { fee, snipes } = isBuyback ? { fee: undefined, snipes: [] } : ownEvents(swap, sameTx, escrows, pairAmountOf, BigInt(100 + ctx.creatorTaxBps));
  const feeTotal = fee ? (fee.args.platform as bigint) + (fee.args.baseDest as bigint) + (fee.args.tax as bigint) : 0n;
  const snipeTokens = snipes.reduce((sum, s) => sum + (s.args.tokens as bigint), 0n);

  // The event's pair amount is net of the fee for a buy (the pair is paid in: the pool got the net and the
  // trader paid that plus the fee) and gross for a sell (the pool paid out the gross and the trader got
  // that less the fee), whichever callback took the fee; see the finding at the top.
  const gross = pairAmount < 0n ? abs(pairAmount) + feeTotal : abs(pairAmount);

  return {
    chain_id: ctx.chainDbId,
    launch_id: ctx.launchId,
    pool_address: null,
    pool_id: poolOf(swap) as Hex,
    sender: getAddress(a.sender as string),
    recipient: null,
    wallet: isBuyback ? null : getAddress(ctx.txFrom),
    is_fee_liquidation: isBuyback,
    amount0: amount0.toString(),
    amount1: amount1.toString(),
    sqrt_price_x96: str(a.sqrtPriceX96),
    tick: Number(a.tick),
    tx_hash: swap.txHash,
    log_index: swap.logIndex,
    block_number: swap.blockNumber.toString(),
    timestamp: iso(ctx.blockTime),
    fee_platform: fee ? str(fee.args.platform) : null,
    fee_base: fee ? str(fee.args.baseDest) : null,
    fee_tax: fee ? str(fee.args.tax) : null,
    snipe_tax_tokens: snipes.length > 0 ? snipeTokens.toString() : null,
    volume_eth: ctx.pairToEth === null ? null : Number(formatUnits(gross, ctx.pairDecimals)) * ctx.pairToEth,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Staking rewards
// ---------------------------------------------------------------------------------------------------------

export type StakingRewardRow = {
  chain_id: number;
  launch_id: number | bigint;
  /** The contract that was notified: the launch's staking pool (dest 0) or its creator vault (dest 1). */
  staking_pool_address: Address;
  /**
   * The reward amount in raw units of reward_currency. The column is V1's WETH amount and is NOT NULL, and
   * V2 has no other amount column, so the amount goes here whatever the currency is; reward_currency and
   * reward_decimals say what it is. A V1-style reader that treats it as WETH must only read V1 rows.
   */
  weth_amount: string;
  /** V1's launched-token reward split. V2 rewards are paid in the pair token only, so both are zero. */
  token_to_rewards: "0";
  token_to_bonus_reserve: "0";
  tx_hash: Hex;
  log_index: number;
  block_number: string;
  timestamp: string;
  reward_currency: Address;
  reward_decimals: number;
  /** Which of the launch's two reward receivers was notified: 0 = the staking pool, 1 = the creator vault. */
  dest: 0 | 1;
};

/**
 * One row per `RewardNotified`. The staking pool only emits it when someone is staked (otherwise the whole
 * amount goes to the fee wallet as `RewardSentToPlatform`), so dest 0 rows are exactly the rewards that
 * reached stakers, as in V1; a creator vault's notification is recorded with dest 1 so the two never mix in
 * an APY.
 */
export function stakingRewardRow(
  e: V2Event,
  ctx: { chainDbId: number; launchId: number | bigint; blockTime: Date; pair: { address: Address; decimals: number }; dest: 0 | 1 },
): StakingRewardRow {
  return {
    chain_id: ctx.chainDbId,
    launch_id: ctx.launchId,
    staking_pool_address: e.address,
    weth_amount: str(e.args.amount),
    token_to_rewards: "0",
    token_to_bonus_reserve: "0",
    tx_hash: e.txHash,
    log_index: e.logIndex,
    block_number: e.blockNumber.toString(),
    timestamp: iso(ctx.blockTime),
    reward_currency: getAddress(ctx.pair.address ?? ZERO_ADDRESS),
    reward_decimals: ctx.pair.decimals,
    dest: ctx.dest,
  };
}

// ---------------------------------------------------------------------------------------------------------
// Burns
// ---------------------------------------------------------------------------------------------------------

export type BurnRow = {
  chain_id: number;
  launch_id: number | bigint;
  burner: Address;
  amount: string;
  tx_hash: Hex;
  log_index: number;
  block_number: string;
  timestamp: string;
  source: "auto_claim";
  fee_locker_position_id: null;
  claim_tx_hash: Hex;
};

/**
 * One row per `BoughtBackAndBurned`: the escrow spent pair tokens on the launched token and burned it.
 * token_burns only allows 'spontaneous' and 'auto_claim'; a burn the protocol makes on its own is V1's
 * auto_claim (FeeLocker burning claimed fees), so it is recorded as that, with the transaction as its
 * claim. The burn's own Transfer(escrow -> 0) is a different log in the same transaction and would be a
 * second row under the (tx_hash, log_index) key, so whoever indexes launched-token Transfers must skip a
 * burn from the escrow.
 */
export function burnRow(e: V2Event, ctx: { chainDbId: number; launchId: number | bigint; blockTime: Date }): BurnRow {
  return {
    chain_id: ctx.chainDbId,
    launch_id: ctx.launchId,
    burner: e.address,
    amount: str(e.args.tokensBurned),
    tx_hash: e.txHash,
    log_index: e.logIndex,
    block_number: e.blockNumber.toString(),
    timestamp: iso(ctx.blockTime),
    source: "auto_claim",
    fee_locker_position_id: null,
    claim_tx_hash: e.txHash,
  };
}
