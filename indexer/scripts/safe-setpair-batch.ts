// Builds a Safe Transaction Builder batch that enables the pairs listed in v2/scripts/deployed.robinhood.json
// which the factory does not have yet (setPair from the owner Safe), and proves it first: the whole batch is
// simulated as the Safe (eth_simulateV1), followed in the same simulated block by factory.previewRange on
// each new pair, so a pair whose reference pool the factory would refuse (OracleUnavailable, OracleTooThin,
// InvalidPairConfig) fails here instead of in the Safe.
//
//   cd indexer && npx tsx scripts/safe-setpair-batch.ts            # simulate, write ../v2/safe/<date>-setPair.json
//
// Load the file in the Safe's Transaction Builder (Robinhood Chain), review each call, sign and execute.
// Nothing is sent from here.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, encodeFunctionData, http, type Abi, type Address } from "viem";
import { v2Abis, v2Deployments } from "../src/v2/generated.js";

const CHAIN_ID = 4663;
const RPC = process.env.RPC_URL_ROBINHOOD ?? "https://rpc.mainnet.chain.robinhood.com";
const TICK_SPACING = 200; // v2/scripts/pairs.ts TICK_SPACING; setPair refuses any other

const d = (v2Deployments as Record<number, any>)[CHAIN_ID];
const factory = d.factory as Address;
// The owner Safe and each pair's reference pool and minimum come from the deployment record itself (the
// generated copy keeps only what the site and indexer read).
const record = JSON.parse(readFileSync("../v2/scripts/deployed.robinhood.json", "utf8"));
const safe = record.ownerSafe as Address | undefined;
if (!safe) throw new Error("ownerSafe missing from the deployment record");
const abi = v2Abis.factory as Abi;
const client = createPublicClient({ transport: http(RPC, { retryCount: 3, retryDelay: 1500 }) });

type Listed = { symbol: string; address: Address; decimals: number; oraclePool: Address; minOracleLiquidity: string };
const pairs = (record.pairs as Listed[]).filter((p) => BigInt(p.address) !== 0n);

// Only pairs the factory does not already have enabled.
const todo: Listed[] = [];
for (const p of pairs) {
  const cfg = (await client.readContract({ address: factory, abi, functionName: "pairConfig", args: [p.address] })) as { enabled: boolean };
  if (cfg.enabled) console.log(`${p.symbol.padEnd(6)} already enabled, skipped`);
  else todo.push(p);
}
if (todo.length === 0) {
  console.log("Nothing to do: every listed pair is enabled.");
  process.exit(0);
}

const setPairCalls = todo.map((p) => ({
  to: factory,
  data: encodeFunctionData({
    abi,
    functionName: "setPair",
    args: [p.address, { enabled: true, decimals: p.decimals, tickSpacing: TICK_SPACING, oraclePool: p.oraclePool, minOracleLiquidity: BigInt(p.minOracleLiquidity) }],
  }),
}));

// Simulated as the Safe: every setPair, then a previewRange per new pair, in one block.
const { results } = await client.simulateCalls({
  account: safe,
  calls: [
    ...setPairCalls,
    ...todo.map((p) => ({ to: factory, abi, functionName: "previewRange", args: [p.address] })),
  ],
} as Parameters<typeof client.simulateCalls>[0]);

let ok = true;
results.forEach((r: any, i: number) => {
  const isSet = i < todo.length;
  const p = todo[isSet ? i : i - todo.length];
  const what = isSet ? `setPair(${p.symbol})` : `previewRange(${p.symbol})`;
  if (r.status !== "success") {
    ok = false;
    console.log(`FAIL ${what}: ${r.error?.shortMessage ?? r.error?.message ?? "reverted"}`);
  } else {
    console.log(`ok   ${what}${isSet ? "" : ` -> ${JSON.stringify(r.result, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`}`);
  }
});
if (!ok) {
  console.log("Not writing the batch: fix the failing pairs first.");
  process.exit(1);
}

const date = new Date().toISOString().slice(0, 10);
const batch = {
  version: "1.0",
  chainId: String(CHAIN_ID),
  createdAt: Date.now(),
  meta: {
    name: `Enable launch pairs: ${todo.map((p) => p.symbol).join(", ")}`,
    description:
      `LaunchFactoryV2.setPair for ${todo.map((p) => p.symbol).join(", ")} (from v2/scripts/deployed.robinhood.json). ` +
      "Simulated as this Safe with eth_simulateV1, each followed by previewRange, before this file was written.",
    txBuilderVersion: "1.16.5",
    createdFromSafeAddress: safe,
  },
  transactions: setPairCalls.map((c) => ({ to: c.to, value: "0", data: c.data, contractMethod: null, contractInputsValues: null })),
};
mkdirSync("../v2/safe", { recursive: true });
const out = `../v2/safe/${date}-setPair-${todo.map((p) => p.symbol).join("-")}.json`;
writeFileSync(out, JSON.stringify(batch, null, 2) + "\n");
console.log(`wrote ${out} (${todo.length} transaction${todo.length === 1 ? "" : "s"} for Safe ${safe})`);
