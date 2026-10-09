import assert from "node:assert/strict";
import { BASE_POLL_MS, BLOCKED_MIN_MS, MAX_BACKOFF_MS, isRpcRefusal, nextPollDelay } from "./pollBackoff.js";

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

console.log("pollBackoff: ok");
