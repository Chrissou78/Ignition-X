import assert from "node:assert/strict";
import { createLimitedFetch } from "./rpcTransport.js";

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
for (let i = 1; i < starts.length; i++) {
  assert.ok(starts[i] - starts[i - 1] >= 45, `gap ${i} was ${starts[i] - starts[i - 1]}ms`);
}

// A 403 pauses every request, including ones already queued.
starts.length = 0;
status = 403;
const refused = await limited("http://rpc");
assert.equal(refused.status, 403);
assert.equal(logs.length, 1);
status = 200;
const t0 = Date.now();
await Promise.all([limited("http://rpc"), limited("http://rpc")]);
assert.ok(starts[1] - t0 >= 250, `request after a 403 started ${starts[1] - t0}ms later`);
assert.ok(starts[2] - starts[1] >= 45);

console.log("rpcTransport: ok");
