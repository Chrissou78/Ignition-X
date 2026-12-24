// lib/v2/justLaunched.ts — the token page of a V2 launch the indexer has not written yet, for the creator who was
// just sent there by the launched pop-up (which adds ?launched=<tx hash> to the link).
//
// The launch's row is rebuilt from the createToken receipt's TokenLaunchedV2 event, field for field as the indexer's
// launchRow (indexer/src/v2/rows.ts) builds it, so the buy/sell panel, the price and the reward panels work at once.
// Its id is 0, which every database-backed part of the page reads as "no launch id": trades, holders, candles and
// the safety data stay empty until the real row exists, and the page switches to it by itself (useToken polls).
// Pure functions only, so they can be tested with fixtures.
import { decodeEventLog, getAddress, zeroAddress, type Abi, type Log } from "viem";
import type { TokenDetailRow } from "../api";

/** The query parameter the launched pop-up adds to the token link. */
export const LAUNCHED_PARAM = "launched";

/** `?launched=<hash>` from a location search string, or null when absent or not a transaction hash. */
export function launchedTxFromSearch(search: string): `0x${string}` | null {
  const v = new URLSearchParams(search).get(LAUNCHED_PARAM);
  return v && /^0x[0-9a-fA-F]{64}$/.test(v) ? (v as `0x${string}`) : null;
}

/** The token link with the launch transaction attached, for the launched pop-up. */
export function withLaunchedTx(href: string, txHash: string | undefined): string {
  if (!txHash) return href;
  return `${href}${href.includes("?") ? "&" : "?"}${LAUNCHED_PARAM}=${txHash}`;
}

// The indexer's fee-destination codes (lib/v2/createParams.ts DEST): 0 = stakers, 1 = creator.
const DEST_STAKERS = 0;
const DEST_CREATOR = 1;

export type LaunchedEvent = {
  id: `0x${string}`;
  token: `0x${string}`;
  creator: `0x${string}`;
  pair: `0x${string}`;
  creatorTaxBps: number;
  baseDest: number;
  taxDest: number;
  stealthMinutes: number;
  stakingPool: `0x${string}`;
  creatorVault: `0x${string}`;
  firstBuyAmount: bigint;
  firstBuyTokensOut: bigint;
  tickLower: number;
  tickUpper: number;
  meanTick: number;
  logIndex: number;
};

/** The factory's TokenLaunchedV2 for `token` in a createToken receipt, or null. */
export function findLaunchedEvent(
  logs: readonly Log[],
  opts: { factory: string; factoryAbi: Abi | readonly unknown[]; token: string },
): LaunchedEvent | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== opts.factory.toLowerCase()) continue;
    try {
      const d = decodeEventLog({ abi: opts.factoryAbi as Abi, data: log.data, topics: log.topics, eventName: "TokenLaunchedV2" }) as unknown as {
        args: Record<string, any>;
      };
      const a = d.args;
      if (String(a.token).toLowerCase() !== opts.token.toLowerCase()) continue;
      return {
        id: String(a.id).toLowerCase() as `0x${string}`,
        token: getAddress(a.token),
        creator: getAddress(a.creator),
        pair: getAddress(a.pair),
        creatorTaxBps: Number(a.creatorTaxBps),
        baseDest: Number(a.baseDest),
        taxDest: Number(a.taxDest),
        stealthMinutes: Number(a.stealthMinutes),
        stakingPool: getAddress(a.stakingPool),
        creatorVault: getAddress(a.creatorVault),
        firstBuyAmount: BigInt(a.firstBuyAmount),
        firstBuyTokensOut: BigInt(a.firstBuyTokensOut),
        tickLower: Number(a.tickLower),
        tickUpper: Number(a.tickUpper),
        meanTick: Number(a.meanTick),
        logIndex: log.logIndex ?? 0,
      };
    } catch {
      // another factory event
    }
  }
  return null;
}

/**
 * The launches row the indexer will write for this launch (launchRow), with id 0 and no fee locker or metadata
 * rows. `pair` is the pair currency's symbol and decimals from the deployment's pair list; `tickSpacing` is the
 * pool key's, read from the hook (the swap refuses a key that does not hash to the pool id, so a wrong value can
 * never trade into the wrong pool).
 */
export function launchRowFromEvent(
  e: LaunchedEvent,
  ctx: {
    txHash: string;
    blockNumber: bigint;
    blockTime: Date;
    name: string;
    symbol: string;
    pair: { symbol: string; decimals: number };
    tickSpacing: number;
  },
): TokenDetailRow {
  // The factory's own rule: native ETH is the zero address and always sorts first, so the token is currency1
  // there; against an ERC-20 pair the lower address is currency0.
  const tokenIsCurrency0 = BigInt(e.token) < BigInt(e.pair);
  return {
    id: 0,
    position_id: null,
    token_address: e.token,
    pool_address: null,
    creator: e.creator,
    name: ctx.name,
    symbol: ctx.symbol,
    nft_token_id: null,
    tx_hash: ctx.txHash,
    block_number: ctx.blockNumber.toString(),
    timestamp: ctx.blockTime.toISOString(),
    graduated: false,
    graduated_at: null,
    eth_collected_running: null,
    fee_mode: e.baseDest === DEST_STAKERS ? "stakers" : e.baseDest === DEST_CREATOR ? "creator" : null,
    cto_at: null,
    cto_reason: null,
    version: 2,
    pool_id: e.id,
    pair_currency: e.pair,
    pair_symbol: ctx.pair.symbol,
    pair_decimals: ctx.pair.decimals,
    token_is_currency0: tokenIsCurrency0,
    tick_spacing: ctx.tickSpacing,
    range_tick_lower: e.tickLower,
    range_tick_upper: e.tickUpper,
    oracle_mean_tick: e.meanTick,
    creator_tax_bps: e.creatorTaxBps,
    base_dest: e.baseDest,
    tax_dest: e.taxDest,
    stealth_until: new Date(ctx.blockTime.getTime() + e.stealthMinutes * 60_000).toISOString(),
    staking_pool_address: e.stakingPool,
    creator_vault_address: e.creatorVault,
    first_buy_amount: e.firstBuyAmount.toString(),
    first_buy_tokens_out: e.firstBuyTokensOut.toString(),
    fee_locker_positions: null,
    launch_metadata: null,
  };
}

/** The pair currency's symbol and decimals from the deployment's pair list (the native currency, `native`, is the zero address). */
export function pairInfo(pairs: readonly { symbol: string; address: string; decimals: number }[], pair: string, native = "ETH"): { symbol: string; decimals: number } | null {
  const p = pairs.find((x) => x.address.toLowerCase() === pair.toLowerCase());
  if (p) return { symbol: p.symbol, decimals: p.decimals };
  return pair.toLowerCase() === zeroAddress ? { symbol: native, decimals: 18 } : null;
}
