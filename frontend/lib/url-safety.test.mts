import assert from "node:assert/strict";
import { isSafeUrl, normalizeUrl } from "./url-safety.ts";

assert.equal(normalizeUrl("ignition-x.com"), "https://ignition-x.com");
assert.equal(normalizeUrl("  www.ignition-xcom "), "https://www.ignition-xcom");
assert.equal(normalizeUrl("x.com/ignitionx?s=1"), "https://x.com/ignitionx?s=1");
assert.equal(normalizeUrl("http://t.me/ignitionx"), "https://t.me/ignitionx");
assert.equal(normalizeUrl("https://ignition-x.com"), "https://ignition-x.com");
assert.equal(normalizeUrl("@ignitionx"), "@ignitionx");
assert.equal(normalizeUrl(""), "");
assert.ok(isSafeUrl(normalizeUrl("www.ignition-xcom")), "a bare domain becomes acceptable to the server");
console.log("url-safety: ok");
