// Loads the recorded fork scenario (fixtures/fork-scenario.json, written by v2/scripts/fixtures.ts) in the
// shapes the decoding and row-building code takes, for the tests. The fixture holds bigints as strings.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, encodeEventTopics, type Abi, type AbiEvent, type Address, type Hex, type Log } from "viem";
import type { V2ChainConfig } from "./config.js";

export type FixtureLaunch = {
  label: string;
  poolId: Hex;
  token: Address;
  pair: Address;
  creator: Address;
  launchTimestamp: number;
  stakingPool: Address;
  creatorVault: Address;
  txHash: Hex;
};

export type FixtureStep = { label: string; launch: string; side: "buy" | "sell"; wallet: Address; txHash: Hex; amountIn: string; zeroForOne: boolean };

export type Fixture = {
  forkBlock: number;
  contracts: { hook: Address; escrow: Address; factory: Address; poolManager: Address; universalRouter: Address };
  /** The fork's contract addresses as a chain config, which is how decodeV2Logs is told who is who. */
  chain: V2ChainConfig;
  pairs: Record<string, { symbol: string; decimals: number }>;
  launches: FixtureLaunch[];
  steps: FixtureStep[];
  blocks: Record<string, number>;
  txs: Record<string, { from: Address }>;
  logs: Log[];
};

const here = dirname(fileURLToPath(import.meta.url));

export function loadFixture(): Fixture {
  const raw = JSON.parse(readFileSync(join(here, "fixtures", "fork-scenario.json"), "utf8"));
  return {
    ...raw,
    chain: { chainId: raw.chainId, ...raw.contracts, startBlock: BigInt(raw.forkBlock) },
    logs: raw.logs.map((l: any) => ({
      address: l.address,
      topics: l.topics,
      data: l.data,
      blockNumber: BigInt(l.blockNumber),
      transactionHash: l.transactionHash,
      logIndex: l.logIndex,
    })),
  };
}

/** The block time of a block in the fixture, as the indexer would read it from the chain. */
export function blockTime(f: Fixture, blockNumber: bigint): Date {
  return new Date(f.blocks[blockNumber.toString()] * 1000);
}

/**
 * A hand-built log of one event of `abi`, for tests that need a transaction the recorded scenario does not
 * contain. viem has no encoder for a whole log, so it is built from the event's topics and its non-indexed data.
 */
export function makeLog(address: Address, abi: Abi, eventName: string, args: Record<string, unknown>, logIndex: number, txHash: Hex = ("0x" + "11".repeat(32)) as Hex): Log {
  const ev = (abi as readonly AbiEvent[]).find((x) => x.type === "event" && x.name === eventName)!;
  const topics = encodeEventTopics({ abi, eventName, args } as any) as [Hex, ...Hex[]];
  const data = encodeAbiParameters(ev.inputs.filter((i) => !i.indexed), ev.inputs.filter((i) => !i.indexed).map((i) => args[i.name!]));
  return { address, topics, data, blockNumber: 1n, transactionHash: txHash, logIndex, transactionIndex: 0, blockHash: ("0x" + "22".repeat(32)) as Hex, removed: false } as Log;
}
