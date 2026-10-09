import assert from "node:assert/strict";
import { createLimitedFetch, RpcPausedError } from "./rpcTransport.js";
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
  assert.ok(starts[i] - starts[i - 1] >= 45, `gap ${i} was ${starts[i] - starts[i - 1]}ms`);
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

console.log("rpcTransport: ok");
