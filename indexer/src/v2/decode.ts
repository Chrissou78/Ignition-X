// Pure decoding of the logs V2 emits: no RPC, no database. The indexer fetches raw logs from the
// factory, the hook, the escrow, the PoolManager and each launch's staking pool and creator vault, hands
// them to decodeV2Logs, and gets back typed events in chain order; rows.ts turns those into table rows.
// Keeping this free of I/O is what lets the recorded fork scenario test it end to end.

import { decodeEventLog, getAddress, type Abi, type Address, type Hex, type Log } from "viem";
import { V2_CHAINS, v2Abis, type V2ChainConfig } from "./config.js";

export type V2EventKind =
  | "launched"
  | "whitelist"
  | "swap"
  | "fee"
  | "snipe"
  | "cto"
  | "distributed"
  | "buyback"
  | "deferred"
  | "staked"
  | "unstaked"
  | "rewardNotified"
  | "claimed"
  | "rewardToPlatform"
  | "vaultClaimed"
  | "creatorSet";

export type V2Event = {
  kind: V2EventKind;
  /** The emitting contract, checksummed. */
  address: Address;
  blockNumber: bigint;
  txHash: Hex;
  logIndex: number;
  /** The decoded event arguments, by name, exactly as viem returns them (bigints stay bigints). */
  args: Record<string, unknown>;
};

/**
 * What the indexer already knows from earlier passes. Pool ids are bytes32 hex; the two maps are keyed by
 * the receiver's address and hold the launch's database id. Launches made inside the batch being decoded
 * are recognised from their own TokenLaunchedV2 event, so a first buy's Swap (emitted before the factory's
 * event, in the same transaction) and a stake in the launch block still decode.
 */
export type V2Known = {
  pools: Set<Hex>;
  stakingPools: Map<Address, bigint>;
  vaults: Map<Address, bigint>;
};

// The event names each contract's ABI also contains that mean nothing to the indexer (ownership changes,
// wiring, router allowlisting, the platform sweep) are simply absent from these tables and dropped.
const HOOK_EVENTS: Record<string, V2EventKind> = { FeeTaken: "fee", SnipeTaxTaken: "snipe", Cto: "cto", WhitelistSet: "whitelist" };
const ESCROW_EVENTS: Record<string, V2EventKind> = { Distributed: "distributed", BoughtBackAndBurned: "buyback", PayoutDeferred: "deferred" };
const STAKING_EVENTS: Record<string, V2EventKind> = {
  Staked: "staked",
  Unstaked: "unstaked",
  RewardNotified: "rewardNotified",
  Claimed: "claimed",
  RewardSentToPlatform: "rewardToPlatform",
};
const VAULT_EVENTS: Record<string, V2EventKind> = { CreatorSet: "creatorSet", RewardNotified: "rewardNotified", Claimed: "vaultClaimed" };

const lower = (a: string) => a.toLowerCase();

function decodeOne(abi: Abi, log: Log): { eventName: string; args: Record<string, unknown> } | null {
  try {
    const d = decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    return { eventName: String(d.eventName), args: (d.args ?? {}) as Record<string, unknown> };
  } catch {
    // A topic the ABI does not know (another contract's event at the same address cannot happen, but a
    // proxy upgrade or a new event could): not ours to interpret.
    return null;
  }
}

export function decodeV2Logs(
  logs: Log[],
  known: V2Known,
  chains: V2ChainConfig[] = Object.values(V2_CHAINS),
): V2Event[] {
  const factories = new Set(chains.map((c) => lower(c.factory)));
  const hooks = new Set(chains.map((c) => lower(c.hook)));
  const escrows = new Set(chains.map((c) => lower(c.escrow)));
  const managers = new Set(chains.map((c) => lower(c.poolManager)));

  const pools = new Set([...known.pools].map(lower));
  const stakingPools = new Set([...known.stakingPools.keys()].map(lower));
  const vaults = new Set([...known.vaults.keys()].map(lower));

  // First pass: launches inside this batch make their pool, staking pool and vault known to the rest of it.
  for (const log of logs) {
    if (!factories.has(lower(log.address))) continue;
    const d = decodeOne(v2Abis.factory as Abi, log);
    if (d?.eventName !== "TokenLaunchedV2") continue;
    pools.add(lower(String(d.args.id)));
    stakingPools.add(lower(String(d.args.stakingPool)));
    vaults.add(lower(String(d.args.creatorVault)));
  }

  const events: V2Event[] = [];
  for (const log of logs) {
    // A pending log has no position and cannot be keyed; the indexer only asks for confirmed ranges.
    if (log.blockNumber === null || log.transactionHash === null || log.logIndex === null) continue;
    const a = lower(log.address);

    let abi: Abi;
    let kinds: Record<string, V2EventKind>;
    if (factories.has(a)) { abi = v2Abis.factory as Abi; kinds = { TokenLaunchedV2: "launched" }; }
    else if (hooks.has(a)) { abi = v2Abis.hook as Abi; kinds = HOOK_EVENTS; }
    else if (escrows.has(a)) { abi = v2Abis.escrow as Abi; kinds = ESCROW_EVENTS; }
    else if (managers.has(a)) { abi = v2Abis.poolManagerSwapEvent as Abi; kinds = { Swap: "swap" }; }
    else if (stakingPools.has(a)) { abi = v2Abis.stakingPool as Abi; kinds = STAKING_EVENTS; }
    else if (vaults.has(a)) { abi = v2Abis.creatorVault as Abi; kinds = VAULT_EVENTS; }
    else continue;

    const d = decodeOne(abi, log);
    const kind = d && kinds[d.eventName];
    if (!d || !kind) continue;

    // The PoolManager emits Swap for every pool on the chain; only our launches' pools matter.
    if (kind === "swap" && !pools.has(lower(String(d.args.id)))) continue;
    // The hook announces a whitelist for every launch, empty ones included; an empty one sets nothing.
    if (kind === "whitelist" && (d.args.wallets as unknown[]).length === 0) continue;

    events.push({
      kind,
      address: getAddress(log.address),
      blockNumber: log.blockNumber,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
      args: d.args,
    });
  }

  return events.sort((x, y) => (x.blockNumber < y.blockNumber ? -1 : x.blockNumber > y.blockNumber ? 1 : x.logIndex - y.logIndex));
}
