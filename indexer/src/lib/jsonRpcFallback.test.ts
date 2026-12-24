import assert from "node:assert/strict";
import { createJsonRpcFallback, chainFallbacks } from "./jsonRpcFallback.js";
import { createLimitedFetch } from "./rpcTransport.js";

const json = (status: number, obj: unknown) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

// The fallback posts the same body and returns the JSON answer.
let seen = "";
const ok = createJsonRpcFallback("https://fallback.example/key", (async (_u: any, init: any) => {
  seen = init.body;
  return json(200, { jsonrpc: "2.0", id: 1, result: "0x10" });
}) as typeof fetch);
assert.deepEqual(await ok('{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}'), { jsonrpc: "2.0", id: 1, result: "0x10" });
assert.equal(seen, '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}');

// An HTTP error is not an answer, and the message never contains the URL.
const bad = createJsonRpcFallback("https://fallback.example/secretkey", (async () => json(429, {})) as typeof fetch);
await assert.rejects(() => bad("{}"), (e: Error) => /HTTP 429/.test(e.message) && !e.message.includes("secretkey"));

// chainFallbacks: first answer wins, a failing one is skipped.
const chained = chainFallbacks(async () => { throw new Error("etherscan cannot"); }, async () => ({ result: "ok" }));
assert.deepEqual(await chained("{}"), { result: "ok" });
await assert.rejects(() => chainFallbacks(async () => { throw new Error("a"); })("{}"), /a/);

// End to end through the limiter: the public node refuses with 429, the fallback answers, the caller gets 200.
let fallbackCalls = 0;
const limited = createLimitedFetch({
  minIntervalMs: 0,
  cooldownMs: 30_000,
  fetch: (async () => json(429, { error: "Too Many Requests" })) as typeof fetch,
  log: () => {},
  fallback: async () => { fallbackCalls++; return { jsonrpc: "2.0", id: 1, result: "0x1" }; },
  fallbackName: "dRPC",
});
const r1 = await limited("https://public.example", { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}' });
assert.equal(r1.status, 200);
// During the pause that followed, requests go straight to the fallback without touching the node.
const r2 = await limited("https://public.example", { method: "POST", body: '{"jsonrpc":"2.0","id":2,"method":"eth_blockNumber"}' });
assert.equal(r2.status, 200);
assert.equal(fallbackCalls, 2);
console.log("ok   jsonRpcFallback");
