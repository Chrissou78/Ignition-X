// decodeV2Logs against the recorded fork scenario (fixtures/fork-scenario.json, produced by
// v2/scripts/fixtures.ts) plus a few synthetic logs for the cases the scenario cannot contain.
import { encodeAbiParameters, encodeEventTopics, type Abi, type AbiEvent, type Address, type Hex, type Log } from "viem";
import { decodeV2Logs, type V2Event, type V2Known } from "./decode.js";
import { v2Abis } from "./config.js";
import { loadFixture } from "./fixture.js";

let failures = 0;
const check = (n: string, c: boolean) => { console.log(`${c ? "ok  " : "FAIL"} ${n}`); if (!c) failures++; };

const f = loadFixture();
const none: V2Known = { pools: new Set(), stakingPools: new Map(), vaults: new Map() };
const events = decodeV2Logs(f.logs, none, [f.chain]);
const count = (kind: string, es: V2Event[] = events) => es.filter((e) => e.kind === kind).length;

check("3 launches", count("launched") === 3);
check("1 non-empty whitelist (the two empty ones set nothing)", count("whitelist") === 1);
check("swaps: 9 trades and 1 buy-back", count("swap") === 10);
check("a fee event for every swap that paid one (all but the buy-back)", count("fee") === 9 && count("fee") === count("swap") - 1);
check("1 snipe tax", count("snipe") === 1);
check("1 cto", count("cto") === 1);
check("distributed >= 2", count("distributed") >= 2);
check("1 buyback", count("buyback") === 1);
check("no deferred payouts in the scenario", count("deferred") === 0);
check("1 staked", count("staked") === 1);
check("1 unstaked", count("unstaked") === 1);
check("claimed >= 2 (two staking claims)", count("claimed") >= 2);
check("1 vault claim", count("vaultClaimed") === 1);
check("1 reward sent to platform (the stake's backlog harvest)", count("rewardToPlatform") === 1);
check("reward notifications reach both pools and vaults", count("rewardNotified") === 5);
check("a creator set per vault that exists (A and B)", count("creatorSet") === 2);

// Chain order, strictly increasing by (block, log index).
check("events are in chain order", events.every((e, i) => i === 0 || e.blockNumber > events[i - 1].blockNumber || (e.blockNumber === events[i - 1].blockNumber && e.logIndex > events[i - 1].logIndex)));

// The first buy's Swap comes before the factory's event in the same transaction, yet decodes: launches in
// the batch make their pool known.
const A = f.launches.find((l) => l.label === "A")!;
const launchA = events.find((e) => e.kind === "launched" && e.txHash === A.txHash)!;
const firstBuySwap = events.find((e) => e.kind === "swap" && e.txHash === A.txHash)!;
check("the launch-transaction swap precedes the launch event and still decodes", firstBuySwap.logIndex < launchA.logIndex);

// Pools known from earlier passes: with the factory logs removed, only the named pool's swaps survive.
const withoutFactory = f.logs.filter((l) => l.address.toLowerCase() !== f.chain.factory.toLowerCase());
const onlyA = decodeV2Logs(withoutFactory, { ...none, pools: new Set([A.poolId]) }, [f.chain]);
check("known pool ids filter the PoolManager swaps", count("swap", onlyA) === 7 && onlyA.filter((e) => e.kind === "swap").every((e) => String(e.args.id) === A.poolId));
check("and nothing from an unknown staking pool or vault is decoded", count("staked", onlyA) === 0 && count("vaultClaimed", onlyA) === 0);
const known = decodeV2Logs(withoutFactory, { pools: new Set(f.launches.map((l) => l.poolId)), stakingPools: new Map<Address, bigint>([[A.stakingPool, 1n]]), vaults: new Map<Address, bigint>([[f.launches.find((l) => l.label === "B")!.creatorVault, 2n]]) }, [f.chain]);
check("a known staking pool's and vault's events decode", count("staked", known) === 1 && count("claimed", known) === 2 && count("vaultClaimed", known) === 1);

// Synthetic logs.
// viem has no encoder for a whole log, so it is built from the event's topics and its non-indexed data.
const log = (address: Address, abi: Abi, eventName: string, args: Record<string, unknown>, logIndex: number): Log => {
  const ev = (abi as readonly AbiEvent[]).find((x) => x.type === "event" && x.name === eventName)!;
  const topics = encodeEventTopics({ abi, eventName, args } as any) as [Hex, ...Hex[]];
  const data = encodeAbiParameters(ev.inputs.filter((i) => !i.indexed), ev.inputs.filter((i) => !i.indexed).map((i) => args[i.name!]));
  return { address, topics, data, blockNumber: 1n, transactionHash: ("0x" + "11".repeat(32)) as Hex, logIndex, transactionIndex: 0, blockHash: ("0x" + "22".repeat(32)) as Hex, removed: false } as Log;
};
const stranger = ("0x" + "ab".repeat(32)) as Hex;
const swapArgs = (id: Hex) => ({ id, sender: f.contracts.universalRouter, amount0: -1n, amount1: 2n, sqrtPriceX96: 3n, liquidity: 4n, tick: 5, fee: 0 });
const synthetic = decodeV2Logs([
  log(f.chain.poolManager, v2Abis.poolManagerSwapEvent as Abi, "Swap", swapArgs(stranger), 0),
  log(f.chain.poolManager, v2Abis.poolManagerSwapEvent as Abi, "Swap", swapArgs(A.poolId), 1),
  log(f.chain.escrow, v2Abis.escrow as Abi, "PayoutDeferred", { id: A.poolId, dest: 1 }, 2),
  log(f.chain.hook, v2Abis.hook as Abi, "OwnershipTransferred", { previousOwner: f.contracts.hook, newOwner: f.contracts.escrow }, 3),
  log(A.creatorVault, v2Abis.creatorVault as Abi, "CreatorSet", { creator: A.creator }, 4),
  log(("0x" + "cd".repeat(20)) as Address, v2Abis.erc20 as Abi, "Transfer", { from: f.contracts.hook, to: f.contracts.escrow, value: 1n }, 5),
], { pools: new Set([A.poolId]), stakingPools: new Map(), vaults: new Map<Address, bigint>([[A.creatorVault, 1n]]) }, [f.chain]);
check("a Swap on a pool that is not ours is dropped", count("swap", synthetic) === 1 && String(synthetic.find((e) => e.kind === "swap")!.args.id) === A.poolId);
check("a payout deferral decodes", count("deferred", synthetic) === 1 && synthetic.find((e) => e.kind === "deferred")!.args.dest === 1);
check("events that mean nothing to the indexer (ownership) and unknown emitters are dropped", synthetic.length === 3);
check("a vault's CreatorSet decodes", count("creatorSet", synthetic) === 1);

if (failures) process.exit(1);
