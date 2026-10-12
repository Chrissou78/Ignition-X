import assert from "node:assert/strict";
import { createEtherscanRpc, EtherscanUnsupported } from "./etherscanRpc.js";
import { createLimitedFetch } from "./rpcTransport.js";

const T0 = "0x" + "a".repeat(64);
const T1 = "0x" + "b".repeat(64);
const row = (block: number, logIndex: string, topic0: string, address = "0xAAA") => ({
  address, topics: [topic0], data: "0x", blockNumber: "0x" + block.toString(16), transactionHash: "0x" + block.toString(16).padStart(64, "0"),
  transactionIndex: "0x", logIndex,
});

// A fake Etherscan: logs per address, paged 1,000 at a time; one rate-limit answer first.
const calls: URLSearchParams[] = [];
let rateLimitOnce = true;
const logsByAddress: Record<string, any[]> = {
  "0xaaa": [row(10, "0x", T0), row(12, "0x1", T1)],
  "0xbbb": [row(11, "0x2", T0, "0xBBB")],
};
const fakeFetch = (async (url: string) => {
  const q = new URL(url).searchParams;
  calls.push(q);
  if (rateLimitOnce) { rateLimitOnce = false; return Response.json({ status: "0", message: "NOTOK", result: "Max rate limit reached" }); }
  if (q.get("module") === "logs") {
    const t0 = q.get("topic0");
    const rows = (logsByAddress[q.get("address")!] ?? []).filter((r) => !t0 || r.topics[0] === t0);
    return rows.length ? Response.json({ status: "1", message: "OK", result: rows }) : Response.json({ status: "0", message: "No records found", result: [] });
  }
  if (q.get("action") === "eth_blockNumber") return Response.json({ jsonrpc: "2.0", id: 1, result: "0x10" });
  return Response.json({ jsonrpc: "2.0", id: 1, error: { message: "nope" } });
}) as unknown as typeof fetch;

const es = createEtherscanRpc({ apiKey: "k", chainId: 4663, minIntervalMs: 0, fetch: fakeFetch, sleep: async () => {} });

// Retried past Etherscan's rate-limit answer.
assert.equal(await es.request("eth_blockNumber"), "0x10");
assert.equal(calls[0].get("chainid"), "4663");

// Several addresses, an OR-list topic filter, merged in block order; "0x" indexes normalised.
const logs = await es.getLogs({ address: ["0xAAA", "0xBBB", "0xaaa"], fromBlock: "0x1", toBlock: "0x20", topics: [[T0]] });
assert.deepEqual(logs.map((l) => l.blockNumber), ["0xa", "0xb"], "T1 filtered out, sorted by block");
assert.equal(logs[0].logIndex, "0x0");
assert.equal(logs[0].transactionIndex, "0x0");
assert.equal(calls.filter((q) => q.get("module") === "logs").length, 2, "each address fetched once (duplicates merged)");
assert.equal(calls.find((q) => q.get("module") === "logs")!.get("fromBlock"), "1", "decimal block numbers for Etherscan");

// Topic filters go to Etherscan: one query per OR-list value, every topic pair ANDed.
calls.length = 0;
const POOL_A = "0x" + "1".repeat(64);
const POOL_B = "0x" + "2".repeat(64);
await es.getLogs({ address: "0xCCC", fromBlock: "0x1", toBlock: "0x2", topics: [T0, [POOL_A, POOL_B]] });
const q = calls.filter((c) => c.get("module") === "logs");
assert.deepEqual(q.map((c) => c.get("topic1")), [POOL_A, POOL_B]);
assert.ok(q.every((c) => c.get("topic0") === T0 && c.get("topic0_1_opr") === "and"));
// Too many combinations: the address's logs are fetched once and filtered locally.
calls.length = 0;
const many = Array.from({ length: 9 }, (_, i) => "0x" + String(i).repeat(64));
await es.getLogs({ address: "0xAAA", fromBlock: "0x1", toBlock: "0x20", topics: [many] });
assert.equal(calls.filter((c) => c.get("module") === "logs").length, 1);
assert.equal(calls[0].get("topic0"), null);

// The indexer's per-pass prefetch (logCache.ts): a long address list with `topics: []` (what viem sends without
// an event). One logs call per address, no topic params, every log kept, merged in chain order.
calls.length = 0;
const watched = ["0xAAA", "0xBBB", ...Array.from({ length: 198 }, (_, i) => "0x" + (0x1000 + i).toString(16))];
const all = await es.getLogs({ address: watched, fromBlock: "0x1", toBlock: "0x20", topics: [] });
const logCalls = calls.filter((c) => c.get("module") === "logs");
assert.equal(logCalls.length, 200, "one Etherscan call per address");
assert.ok(logCalls.every((c) => c.get("topic0") === null));
assert.deepEqual(all.map((l) => l.blockNumber), ["0xa", "0xb", "0xc"], "every topic kept, chain order");

// No address: not answerable (the logs API is per address).
await assert.rejects(es.getLogs({ fromBlock: "0x1", toBlock: "0x2" }), EtherscanUnsupported);
await assert.rejects(es.request("eth_sendRawTransaction", ["0x"]), EtherscanUnsupported);

// JSON-RPC body in, JSON-RPC body out, batches too.
assert.deepEqual(await es.answer(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "eth_chainId" })), { jsonrpc: "2.0", id: 7, result: "0x1237" });
const batch = (await es.answer([{ id: 1, method: "eth_chainId" }, { id: 2, method: "eth_blockNumber" }])) as any[];
assert.deepEqual(batch.map((b) => b.id), [1, 2]);

// In the limiter: a refused request is answered by the fallback, and so is every request during the pause,
// without touching the node again.
let nodeHits = 0;
const lines: string[] = [];
const limited = createLimitedFetch({
  minIntervalMs: 0, cooldownMs: 60_000, log: (m) => lines.push(m),
  fetch: (async () => { nodeHits++; return new Response("", { status: 429 }); }) as unknown as typeof fetch,
  fallback: async (body) => ({ jsonrpc: "2.0", id: JSON.parse(String(body)).id, result: "0x1" }),
  fallbackName: "Etherscan",
});
const body = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "eth_blockNumber" });
const first = await limited("http://rpc", { body });
assert.equal(first.status, 200);
assert.deepEqual(await first.json(), { jsonrpc: "2.0", id: 3, result: "0x1" });
const during = await limited("http://rpc", { body });
assert.equal(during.status, 200);
assert.equal(nodeHits, 1, "the node is not asked again during the pause");
assert.match(lines[0], /answering through Etherscan meanwhile/);

// A fallback that cannot answer leaves the refusal as it was.
const noHelp = createLimitedFetch({
  minIntervalMs: 0, cooldownMs: 60_000, log: () => {},
  fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch,
  fallback: async () => { throw new EtherscanUnsupported("x"); },
});
assert.equal((await noHelp("http://rpc", { body })).status, 429);

// An aborted request (viem's timeout) stops the per-address loop: no further Etherscan call is made for it, so it
// stops taking the shared pacing slots. Aborted after the first address's call here.
{
  const ctl = new AbortController();
  let hits = 0;
  const slow = createEtherscanRpc({
    apiKey: "k", chainId: 4663, minIntervalMs: 0, sleep: async () => {},
    fetch: (async (_url: string, init?: RequestInit) => {
      hits++;
      assert.equal(init?.signal, ctl.signal, "the signal reaches fetch");
      ctl.abort();
      return Response.json({ status: "0", message: "No records found", result: [] });
    }) as unknown as typeof fetch,
  });
  const addrs = Array.from({ length: 5 }, (_, i) => "0x" + (0x2000 + i).toString(16));
  await assert.rejects(slow.getLogs({ address: addrs, fromBlock: "0x1", toBlock: "0x2", topics: [] }, ctl.signal), { name: "AbortError" });
  assert.equal(hits, 1, "no call after the abort");
  // Already aborted: nothing is sent at all.
  await assert.rejects(slow.answer({ id: 1, method: "eth_blockNumber" }, ctl.signal), { name: "AbortError" });
  assert.equal(hits, 1);
  // The limiter hands the request's signal to the fallback.
  let seen: AbortSignal | null | undefined;
  const passes = createLimitedFetch({
    minIntervalMs: 0, cooldownMs: 60_000, log: () => {},
    fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch,
    fallback: async (b, signal) => { seen = signal; return { jsonrpc: "2.0", id: 1, result: "0x1" }; },
  });
  const ctl2 = new AbortController();
  await passes("http://rpc", { body, signal: ctl2.signal });
  assert.equal(seen, ctl2.signal);
}

console.log("etherscanRpc: ok");
