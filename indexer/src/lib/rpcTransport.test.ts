import assert from "node:assert/strict";
import { createLimitedFetch, RpcPausedError, retryAfterMs, rpcMethods } from "./rpcTransport.js";
import { isRpcRefusal } from "./pollBackoff.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const starts: number[] = [];
let status = 200;
const fakeFetch = (async () => {
  starts.push(Date.now());
  return new Response("{}", { status });
}) as typeof fetch;

const logs: string[] = [];
const limited = createLimitedFetch({ minIntervalMs: 50, cooldownMs: 300, fetch: fakeFetch, log: (m) => logs.push(m) });

// Five concurrent requests start one per interval, not all at once.
await Promise.all(Array.from({ length: 5 }, () => limited("http://rpc")));
assert.equal(starts.length, 5);
for (let i = 1; i < starts.length; i++) {
  // Measured from the first start: a late wake-up of one request must not look like a short gap after it.
  assert.ok(starts[i] - starts[0] >= 45 * i, `request ${i} started ${starts[i] - starts[0]}ms after the first`);
}

// A 403 pauses everything: requests already queued and new ones fail at once
// without reaching the network, as a refusal the poll loop backs off from.
starts.length = 0;
status = 403;
const queued = [limited("http://rpc"), limited("http://rpc")];
const [refused, behind] = await Promise.allSettled(queued);
assert.equal(refused.status === "fulfilled" && refused.value.status, 403);
assert.ok(behind.status === "rejected" && behind.reason instanceof RpcPausedError);
assert.equal(logs.length, 1);
status = 200;
await assert.rejects(limited("http://rpc"), RpcPausedError);
assert.equal(starts.length, 1, "nothing was sent during the pause");
assert.ok(isRpcRefusal({ shortMessage: "HTTP request failed.", cause: new RpcPausedError(5) }));

// After the cooldown requests flow again.
await sleep(320);
const ok = await limited("http://rpc");
assert.equal(ok.status, 200);
assert.equal(starts.length, 2);

// Refusal details: the method (never params) and Retry-After.
assert.equal(rpcMethods(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ address: "0xabc" }] })), "eth_getLogs");
assert.equal(rpcMethods(JSON.stringify([{ method: "eth_call" }, { method: "eth_call" }, { method: "eth_blockNumber" }])), "batch[eth_call×2 eth_blockNumber×1]");
assert.equal(rpcMethods(undefined), "?");
assert.equal(retryAfterMs("30"), 30_000);
assert.equal(retryAfterMs(null), null);
assert.equal(retryAfterMs("soon"), null);
assert.equal(retryAfterMs("0"), 1000);
assert.equal(retryAfterMs(new Date(Date.now() + 90_000).toUTCString())! >= 88_000, true);

// A refusal log line names the method and the explaining headers.
const lines: string[] = [];
const refusing = createLimitedFetch({ minIntervalMs: 0, cooldownMs: 300, log: (m) => lines.push(m), fetch: (async () => new Response("{\"error\":\"slow down\"}", { status: 429, headers: { "retry-after": "7", "set-cookie": "x=1" } })) as typeof fetch });
await refusing("http://rpc", { body: JSON.stringify({ method: "eth_call" }) });
assert.match(lines[0], /429 from the RPC on eth_call; pausing all RPC requests for 7s \| [^|]*retry-after=7 \|/);
assert.ok(!lines[0].includes("cookie"));
assert.ok(lines[0].endsWith('body: {"error":"slow down"}'));

// eth_getLogs gets its own, wider spacing; other calls keep the short one.
const logStarts: { m: string; t: number }[] = [];
const spaced = createLimitedFetch({
  minIntervalMs: 10, logsIntervalMs: 120, cooldownMs: 300,
  fetch: (async (_: any, init: any) => { logStarts.push({ m: JSON.parse(init.body).method, t: Date.now() }); return new Response("{}"); }) as typeof fetch,
});
const call = (method: string) => spaced("http://rpc", { body: JSON.stringify({ method }) });
await Promise.all([call("eth_getLogs"), call("eth_blockNumber"), call("eth_getLogs"), call("eth_call")]);
const logsAt = logStarts.filter((s) => s.m === "eth_getLogs").map((s) => s.t);
assert.ok(logsAt[1] - logsAt[0] >= 110, `getLogs gap ${logsAt[1] - logsAt[0]}ms`);
const blockAt = logStarts.find((s) => s.m === "eth_blockNumber")!.t;
assert.ok(blockAt - logsAt[0] < 100, "a light call is not held back by the getLogs spacing");

console.log("rpcTransport: ok");
