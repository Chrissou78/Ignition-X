import assert from "node:assert/strict";
import { routeOutcome, lifiScanUrl } from "./lifiOutcome.js";

const step = (status: string, actions: object[]) => ({ execution: { status, actions } });

// A refund is reported as DONE: it must not read as completed.
const refunded = routeOutcome({
  steps: [step("DONE", [
    { type: "CROSS_CHAIN", status: "DONE", txHash: "0xsource", txLink: "https://x/tx/0xsource" },
    { type: "RECEIVING_CHAIN", status: "DONE", substatus: "REFUNDED", substatusMessage: "The transfer was refunded.", txLink: "https://x/tx/0xrefund" },
  ])],
});
assert.equal(refunded.kind, "refunded");
assert.equal(refunded.detail, "The transfer was refunded.");
assert.equal(refunded.sourceTxHash, "0xsource");
assert.equal(refunded.lastTxLink, "https://x/tx/0xrefund");

assert.equal(routeOutcome({ steps: [step("DONE", [{ status: "DONE", substatus: "PARTIAL" }])] }).kind, "partial");
assert.equal(routeOutcome({ steps: [step("DONE", [{ status: "DONE", substatus: "COMPLETED" }])] }).kind, "completed");
assert.equal(routeOutcome({ steps: [step("DONE", [{ status: "DONE" }]), step("DONE", [{ status: "DONE" }])] }).kind, "completed");
assert.equal(routeOutcome({ steps: [step("DONE", []), step("PENDING", [])] }).kind, "pending");
assert.equal(routeOutcome({ steps: [step("FAILED", [{ status: "FAILED", message: "Slippage too high" }])] }).detail, "Slippage too high");
assert.equal(routeOutcome({ steps: [] }).kind, "pending");
assert.equal(lifiScanUrl("0xabc"), "https://scan.li.fi/tx/0xabc");
console.log("lifiOutcome: all ok");
