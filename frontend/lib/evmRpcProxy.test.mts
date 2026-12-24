import assert from "node:assert/strict";
import { browserRpcUrls, checkEvmRpcBody, createRpcBudget, MAX_EVM_BATCH } from "./evmRpcProxy.js";

const call = (method: string) => ({ jsonrpc: "2.0", id: 1, method, params: [] });
assert.deepEqual(checkEvmRpcBody(call("eth_call")), { ok: true, calls: 1 });
assert.deepEqual(checkEvmRpcBody([call("eth_call"), call("eth_getBalance")]), { ok: true, calls: 2 });
for (const bad of ["eth_sendRawTransaction", "eth_getLogs", "debug_traceCall", "eth_sign"]) assert.equal(checkEvmRpcBody(call(bad)).ok, false, bad);
assert.equal(checkEvmRpcBody([call("eth_call"), call("eth_getLogs")]).ok, false, "one refused call refuses the batch");
for (const bad of [null, [], "x", {}, [null]]) assert.equal(checkEvmRpcBody(bad).ok, false);
assert.equal(checkEvmRpcBody(Array(MAX_EVM_BATCH + 1).fill(call("eth_call"))).ok, false);

const site = "https://bridge.ignition-x.com";
assert.deepEqual(browserRpcUrls(4663, "https://pub", site), ["https://pub", `${site}/api/rpc/evm/4663`], "public first, then the backup");
assert.deepEqual(browserRpcUrls(99901, "https://pub", site), ["https://pub"], "no backup for this chain");
assert.deepEqual(browserRpcUrls(4663, "https://pub", undefined), ["https://pub"], "no origin on the server");

const take = createRpcBudget(3, 5);
assert.ok(take("a", 3, 100_000));
assert.ok(!take("a", 1, 100_001), "client budget");
assert.ok(take("b", 2, 100_002), "another client has its own");
assert.ok(!take("c", 1, 100_003), "shared total");
assert.ok(take("a", 1, 160_000), "a new window starts over");
console.log("evmRpcProxy: all ok");
