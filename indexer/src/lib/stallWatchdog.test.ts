import assert from "node:assert/strict";
import { stalledChains, startStallWatchdog } from "./stallWatchdog.js";

const now = 1_000_000_000;
const MIN = 60_000;
const progress = new Map([["robinhood", now - 5 * MIN], ["robinhood-testnet", now - 20 * MIN]]);
assert.deepEqual(stalledChains(progress, now, 15 * MIN), ["robinhood-testnet"]);
assert.deepEqual(stalledChains(new Map([["robinhood", now - 14 * MIN]]), now, 15 * MIN), []);
assert.deepEqual(stalledChains(new Map(), now, 15 * MIN), []);

// The watchdog calls exit(1) once a chain is stalled.
let exited: number | null = null;
const t = startStallWatchdog(new Map([["robinhood", Date.now() - 20 * MIN]]), 15 * MIN, 10, (c) => { exited = c; });
await new Promise((r) => setTimeout(r, 40));
clearInterval(t);
assert.equal(exited, 1);
console.log("ok   stallWatchdog");
