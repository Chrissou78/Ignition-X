// lib/logCache.ts against a mock node: a real viem client whose transport answers eth_getLogs from a fixed set
// of raw logs with go-ethereum's matching rules. Every check compares the cache's answer with the same
// client.getLogs call made directly (deepStrictEqual), and counts the eth_getLogs requests that reached the node.
import assert from "node:assert/strict";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  numberToHex,
  parseAbi,
  type AbiEvent,
  type Address,
  type Hex,
} from "viem";
import { createLogCache, topicsMatch, topicsOf, topicsSubsume } from "./logCache.js";

const erc20 = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const erc721 = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)"]);
const staking = parseAbi([
  "event Staked(address indexed user, uint256 amount)",
  "event Unstaked(address indexed user, uint256 amount)",
  "event RewardNotified(uint256 wethAmount, uint256 tokenToRewards, uint256 tokenToBonusReserve)",
]);
const v4 = parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1)"]);
const notInAbi = parseAbi(["event Other(uint256 x)"]);
const unindexed = parseAbi(["event Transfer(address from, address to, uint256 value)"]);

const addr = (n: number) => getAddress(numberToHex(n, { size: 20 })) as Address;
const [T1, T2, T3, P1, P2, PM, NFT] = [1, 2, 3, 4, 5, 6, 7].map((n) => addr(0x1000 + n));
const [A, B, C] = [addr(0xa), addr(0xb), addr(0xc)];
const ID1 = numberToHex(1, { size: 32 });
const ID2 = numberToHex(2, { size: 32 });
const ID3 = numberToHex(3, { size: 32 });

// --- the mock chain -------------------------------------------------------------------------------------------
type RawLog = { address: string; topics: Hex[]; data: Hex; blockNumber: Hex; logIndex: Hex; transactionHash: Hex; transactionIndex: Hex; blockHash: Hex; removed: false };
const chain: RawLog[] = [];
const logIndexInBlock = new Map<number, number>();
function emit(block: number, address: Address, abi: readonly AbiEvent[], eventName: string, args: Record<string, unknown>, data: Hex) {
  const i = logIndexInBlock.get(block) ?? 0;
  logIndexInBlock.set(block, i + 1);
  chain.push({
    address: address.toLowerCase(),
    topics: encodeEventTopics({ abi, eventName, args } as any) as Hex[],
    data,
    blockNumber: numberToHex(block),
    logIndex: numberToHex(i),
    transactionHash: numberToHex(block * 1000 + i, { size: 32 }),
    transactionIndex: "0x0",
    blockHash: numberToHex(block, { size: 32 }),
    removed: false,
  });
}
const amount = (v: bigint) => encodeAbiParameters([{ type: "uint256" }], [v]);
const transfer = (b: number, token: Address, from: Address, to: Address, v: bigint) => emit(b, token, erc20, "Transfer", { from, to }, amount(v));
for (let b = 100; b < 140; b++) {
  // Interleaved across addresses within each block, so ordering across sources is exercised.
  transfer(b, b % 2 ? T1 : T2, A, B, BigInt(b));
  emit(b, P1, staking, "Staked", { user: A }, amount(BigInt(b)));
  transfer(b, T3, b % 3 ? B : C, A, 0n);
  if (b % 4 === 0) emit(b, P2, staking, "RewardNotified", {}, encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [1n, 2n, 3n]));
  if (b % 5 === 0) emit(b, P1, staking, "Unstaked", { user: B }, amount(7n));
  const id = [ID1, ID2, ID3][b % 3];
  emit(b, PM, v4, "Swap", { id, sender: A }, encodeAbiParameters([{ type: "int128" }, { type: "int128" }], [BigInt(-b), BigInt(b)]));
  emit(b, T1, notInAbi, "Other", {}, amount(1n));
  // A Transfer with nothing indexed has the same selector and a single topic: a filter on `from` must skip it.
  if (b % 6 === 0) emit(b, T1, unindexed, "Transfer", {}, encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [A, B, 5n]));
  // An ERC721 Transfer shares the ERC20 selector but has a 4th topic and no data: strict decoding drops it.
  if (b % 7 === 0) emit(b, NFT, erc721, "Transfer", { from: A, to: C, tokenId: BigInt(b) }, "0x");
}

let requests: { address: unknown; topics: unknown }[] = [];
let failNext: ((filter: any) => boolean) | null = null;
const lower = (s: string) => s.toLowerCase();
function node(filter: any): RawLog[] {
  const from = BigInt(filter.fromBlock);
  const to = BigInt(filter.toBlock);
  const addrs: string[] = filter.address == null ? [] : (Array.isArray(filter.address) ? filter.address : [filter.address]).map(lower);
  const topics: (Hex | Hex[] | null)[] = filter.topics ?? [];
  return chain.filter((l) => {
    const n = BigInt(l.blockNumber);
    if (n < from || n > to) return false;
    if (addrs.length > 0 && !addrs.includes(l.address)) return false;
    // go-ethereum filterLogs
    if (topics.length > l.topics.length) return false;
    return topics.every((t, i) => t == null || (Array.isArray(t) ? t.length === 0 || t.map(lower).includes(lower(l.topics[i])) : lower(t) === lower(l.topics[i])));
  });
}
const client = createPublicClient({
  transport: custom({
    async request({ method, params }: any) {
      if (method !== "eth_getLogs") throw new Error(`unexpected ${method}`);
      requests.push({ address: params[0].address, topics: params[0].topics });
      if (failNext?.(params[0])) throw new Error("node refused");
      return structuredClone(node(params[0]));
    },
  }, { retryCount: 0 }),
});

const count = async <T>(fn: () => Promise<T>) => {
  requests = [];
  const out = await fn();
  return { out, n: requests.length, reqs: requests };
};
/** The cache's answer equals client.getLogs's for the same params; returns how many requests the cache made. */
async function same(cache: ReturnType<typeof createLogCache>, params: any, label: string): Promise<number> {
  const direct = await client.getLogs(params);
  const { out, n } = await count(() => cache.getLogs(params));
  assert.deepStrictEqual(out, direct, label);
  return n;
}

const range = { fromBlock: 100n, toBlock: 139n };
const transferEvent = erc20[0];
const SWAP = v4[0];

// --- topic helpers --------------------------------------------------------------------------------------------
{
  const sig = topicsOf({ event: transferEvent })[0] as Hex;
  assert.deepStrictEqual(topicsOf({}), []);
  assert.deepStrictEqual(topicsOf({ events: staking as unknown as AbiEvent[] }).length, 1, "events: one OR-list at topic0");
  // Geth: a filter longer than the log's topics never matches, even with wildcards in the extra positions.
  assert.equal(topicsMatch([sig, null, null, null], [sig, sig, sig]), false);
  assert.equal(topicsMatch([sig, null, []], [sig, sig, sig]), true);
  assert.equal(topicsMatch([[sig, ID1]], [ID1.toUpperCase().replace("0X", "0x") as Hex]), true, "case-insensitive");
  assert.equal(topicsSubsume([], [sig, ID1]), true);
  assert.equal(topicsSubsume([sig, [ID1, ID2], null], [sig, [ID2], null]), true);
  assert.equal(topicsSubsume([sig, [ID1, ID2], null], [sig, [ID2, ID3], null]), false);
  assert.equal(topicsSubsume([sig, [ID1], null], [sig]), false, "a shorter request may match logs the longer source never fetched");
  assert.equal(topicsSubsume([sig, ID1], [sig, null]), false);
  assert.equal(topicsSubsume([sig, null, null], [sig]), false, "trailing wildcards still demand that many topics");
}

// --- full coverage: one prefetch request, every section from memory -------------------------------------------
{
  const cache = createLogCache(client);
  const { n } = await count(() => cache.prefetch(100n, 139n, [{ address: [T1, T2, T3, P1, P2, NFT] }]));
  assert.equal(n, 1, "one request for six addresses");
  assert.deepStrictEqual(requests[0].topics, [], "no topic filter, as getLogs sends it");

  assert.equal(await same(cache, { address: [T1, T2, T3], event: transferEvent, ...range }, "transfers, three tokens"), 0);
  assert.equal(await same(cache, { address: [P1, P2], events: staking, ...range }, "multiple events"), 0);
  assert.equal(await same(cache, { address: P1, events: staking, ...range }, "single address string"), 0);
  assert.equal(await same(cache, { address: [T1, P1], ...range }, "no event: formatted raw logs"), 0);
  // args on a single event become topics for the node and an includesArgs filter in viem; both must agree.
  assert.equal(await same(cache, { address: [T1, T2, T3], event: transferEvent, args: { from: A }, ...range }, "args filter"), 0);
  assert.equal(await same(cache, { address: [T3], event: transferEvent, args: { from: [B, C] }, ...range }, "args OR-list"), 0);
  assert.equal(await same(cache, { address: [T1], event: transferEvent, args: { from: A }, strict: true, ...range }, "args filter, one-topic Transfer"), 0);
  assert.equal(await same(cache, { address: [T1], event: transferEvent, args: { from: A }, ...range }, "args filter, one-topic Transfer, lenient"), 0);
  assert.equal(await same(cache, { address: [T1, T2, T3], event: transferEvent, args: { to: C }, ...range }, "args match nothing"), 0);
  // NFT shares the Transfer selector with a 4th topic: strict false keeps a lenient decode, strict true drops it.
  assert.equal(await same(cache, { address: [NFT, T1], event: transferEvent, ...range }, "lenient decode"), 0);
  assert.equal(await same(cache, { address: [NFT, T1], event: transferEvent, strict: true, ...range }, "strict decode"), 0);
  assert.equal(await same(cache, { address: [T1], events: [...erc20, ...notInAbi], ...range }, "events incl. one emitted only there"), 0);
  // A narrower block range inside the prefetched one is answered from it.
  assert.equal(await same(cache, { address: [T1, P1], events: staking, fromBlock: 110n, toBlock: 120n }, "sub-range"), 0);
  const ordered = await cache.getLogs({ address: [T1, T2, T3, P1, P2], ...range });
  for (let i = 1; i < ordered.length; i++) {
    const [x, y] = [ordered[i - 1], ordered[i]];
    assert.ok(x.blockNumber < y.blockNumber || (x.blockNumber === y.blockNumber && x.logIndex < y.logIndex), "chain order");
  }
  assert.equal(cache.stats.direct, 0);
}

// --- fallback: addresses the prefetch did not cover go to the node, and only those ------------------------------
{
  const cache = createLogCache(client);
  await cache.prefetch(100n, 139n, [{ address: [T1, P1] }]);
  // T2/T3 stand for a token launched in this very range: its logs must still be there.
  const params = { address: [T1, T2, T3], event: transferEvent, ...range };
  const direct = await client.getLogs(params);
  const { out, n, reqs } = await count(() => cache.getLogs(params));
  assert.deepStrictEqual(out, direct, "merged answer equals the direct one, in chain order");
  assert.equal(n, 1);
  assert.deepStrictEqual(reqs[0].address, [T2, T3], "only the uncovered addresses are asked for");
  assert.ok(out.some((l: any) => getAddress(l.address) === T2) && out.some((l: any) => getAddress(l.address) === T1));
  // Nothing covered at all: the original params go through untouched.
  const { n: n2, reqs: r2 } = await count(() => cache.getLogs({ address: P2, events: staking, ...range }));
  assert.equal(n2, 1);
  assert.equal(r2[0].address, P2);
  assert.equal(await same(cache, { address: [P1, P2], events: staking, args: undefined, ...range }, "staking, half covered"), 1);
  // Outside the prefetched range, or a block tag, or no address: straight to the node.
  assert.equal(await same(cache, { address: [T1], fromBlock: 90n, toBlock: 110n }, "range starts earlier"), 1);
  assert.equal(await same(cache, { address: [T1], fromBlock: 120n, toBlock: 150n }, "range ends later"), 1);
  assert.equal(await same(cache, { address: [], fromBlock: 100n, toBlock: 101n }, "empty address list means every address"), 1);
  assert.equal(await same(cache, { fromBlock: 100n, toBlock: 101n }, "no address"), 1);
}

// --- a topic-filtered source (the V4 PoolManager): serves narrower requests only ---------------------------------
{
  const cache = createLogCache(client);
  await cache.prefetch(100n, 139n, [{ address: [PM], topics: topicsOf({ event: SWAP, args: { id: [ID1, ID2] } }) }]);
  assert.deepStrictEqual(requests.at(-1)!.topics, topicsOf({ event: SWAP, args: { id: [ID1, ID2] } }));
  assert.equal(await same(cache, { address: PM, event: SWAP, args: { id: [ID1, ID2] }, ...range }, "same ids"), 0);
  assert.equal(await same(cache, { address: PM, event: SWAP, args: { id: [ID2] }, ...range }, "subset of ids"), 0);
  assert.equal(await same(cache, { address: PM, event: SWAP, args: { id: ID1, sender: A }, ...range }, "narrower still"), 0);
  assert.equal(await same(cache, { address: PM, event: SWAP, args: { id: [ID2, ID3] }, ...range }, "an id it never fetched"), 1);
  assert.equal(await same(cache, { address: PM, event: SWAP, ...range }, "every swap"), 1);
  assert.equal(await same(cache, { address: PM, ...range }, "raw, no filter"), 1);
}

// --- chunking: many addresses, several requests, one merged answer ---------------------------------------------
{
  const cache = createLogCache(client, { chunkSize: 2 });
  const { n } = await count(() => cache.prefetch(100n, 139n, [{ address: [T1, T2, T3, P1, P2] }]));
  assert.equal(n, 3, "five addresses in chunks of two");
  assert.deepStrictEqual(requests.map((r) => (r.address as string[]).length), [2, 2, 1]);
  assert.equal(await same(cache, { address: [T3, T1, P2, T2, P1], ...range }, "across chunks, chain order"), 0);
  assert.equal(await same(cache, { address: [T1, T2, T3], event: transferEvent, ...range }, "transfers across chunks"), 0);
  // Duplicates in the source list are fetched once.
  const dup = createLogCache(client, { chunkSize: 2 });
  const { n: nd } = await count(() => dup.prefetch(100n, 139n, [{ address: [T1, T1.toLowerCase() as Address, T2] }]));
  assert.equal(nd, 1);
}

// --- failures ---------------------------------------------------------------------------------------------------
{
  // A failing source fails the prefetch (and so the pass), exactly as a failing getLogs did.
  const cache = createLogCache(client);
  failNext = () => true;
  await assert.rejects(cache.prefetch(100n, 139n, [{ address: [T1] }]), /node refused/);
  failNext = null;

  // A failing OPTIONAL source is dropped: its requests then go to the node, and the rest is still served.
  const warnings: string[] = [];
  const partial = createLogCache(client, { log: (m) => warnings.push(m) });
  failNext = (f) => f.address?.[0] === PM.toLowerCase();
  await partial.prefetch(100n, 139n, [
    { address: [T1, T2] },
    { address: [PM], topics: topicsOf({ event: SWAP, args: { id: [ID1] } }), optional: true, label: "swaps" },
  ]);
  failNext = null;
  assert.equal(partial.stats.droppedSources, 1);
  assert.equal(warnings.length, 1);
  assert.equal(await same(partial, { address: PM, event: SWAP, args: { id: [ID1] }, ...range }, "dropped source, direct"), 1);
  assert.equal(await same(partial, { address: [T1, T2], event: transferEvent, ...range }, "the rest still cached"), 0);
  // A failing fallback request rejects the getLogs call, as client.getLogs would.
  failNext = () => true;
  await assert.rejects(partial.getLogs({ address: [T1, T3], event: transferEvent, ...range }), /node refused/);
  failNext = null;
}

// --- returned objects are independent: a section sorting or editing its logs cannot affect another --------------
{
  const cache = createLogCache(client);
  await cache.prefetch(100n, 139n, [{ address: [T1] }]);
  const first = await cache.getLogs({ address: [T1], ...range });
  first[0].topics.push("0xdead" as Hex);
  first[0].data = "0x";
  first.reverse();
  assert.equal(await same(cache, { address: [T1], ...range }, "unaffected by a caller's edits"), 0);
}

console.log("logCache tests passed");
