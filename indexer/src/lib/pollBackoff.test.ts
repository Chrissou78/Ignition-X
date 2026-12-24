import assert from "node:assert/strict";
import { BASE_POLL_MS, BLOCKED_MIN_MS, MAX_BACKOFF_MS, MIN_BLOCK_SPAN, isRpcLimitError, isRpcRefusal, nextBlockSpan, nextPollDelay } from "./pollBackoff.js";

// Healthy: plain poll interval.
assert.equal(nextPollDelay(0, false), BASE_POLL_MS);

// Ordinary failures double, then cap.
assert.equal(nextPollDelay(1, false), 16_000);
assert.equal(nextPollDelay(2, false), 32_000);
assert.equal(nextPollDelay(20, false), MAX_BACKOFF_MS);

// Refusals wait at least a minute, then follow the same curve to the cap.
assert.equal(nextPollDelay(1, true), BLOCKED_MIN_MS);
assert.equal(nextPollDelay(4, true), 128_000);
assert.equal(nextPollDelay(20, true), MAX_BACKOFF_MS);

// Refusal detection, including viem's wrapped HttpRequestError.
assert.ok(isRpcRefusal({ status: 403 }));
assert.ok(isRpcRefusal({ shortMessage: "HTTP request failed.", cause: { status: 429 } }));
assert.ok(isRpcRefusal({ message: "HTTP request failed.\n\nStatus: 403\nDetails: <title>Just a moment...</title>" }));
assert.ok(isRpcRefusal({ details: "Too Many Requests" }));
assert.ok(!isRpcRefusal(new Error("fetch failed")));
assert.ok(!isRpcRefusal({ status: 500 }));
assert.ok(!isRpcRefusal(undefined));

// Limit and timeout errors (the span halves on these too), including wrapped ones.
assert.ok(isRpcLimitError({ shortMessage: "RPC Request failed.", cause: { message: "query returned more than 10000 results" } }));
assert.ok(isRpcLimitError({ details: "Log response size exceeded. You can make eth_getLogs requests with up to a 2K block range" }));
assert.ok(isRpcLimitError({ message: "too many results, limit is 10000" }));
assert.ok(isRpcLimitError({ message: "block range limit exceeded" }));
assert.ok(isRpcLimitError(new Error("Etherscan getLogs: more than 10,000 logs in the range")));
assert.ok(isRpcLimitError({ status: 413 }));
assert.ok(isRpcLimitError({ shortMessage: "HTTP request failed.", cause: { status: 504 } }));
assert.ok(isRpcLimitError({ name: "TimeoutError", shortMessage: "The request took too long to respond." }));
assert.ok(isRpcLimitError({ message: "request timed out" }));
assert.ok(isRpcLimitError({ message: "HTTP request failed.\n\nStatus: 504\nDetails: Gateway Timeout" }));
assert.ok(!isRpcLimitError(new Error("fetch failed")));
assert.ok(!isRpcLimitError({ status: 500, message: "internal error" }));
assert.ok(!isRpcLimitError({ status: 429 }), "a refusal is isRpcRefusal's, not this");
assert.ok(!isRpcLimitError(undefined));

// Block span: halves on a refusal (floor 100), grows by half after a good pass (cap = max).
assert.equal(nextBlockSpan(5000n, 5000n, true), 2500n);
assert.equal(nextBlockSpan(150n, 5000n, true), MIN_BLOCK_SPAN);
assert.equal(nextBlockSpan(100n, 5000n, false), 150n);
assert.equal(nextBlockSpan(4000n, 5000n, false), 5000n);
assert.equal(nextBlockSpan(5000n, 5000n, false), 5000n);

console.log("pollBackoff: ok");
