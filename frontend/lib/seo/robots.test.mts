import assert from "node:assert/strict";
import { robotsFor } from "./robots.js";

const open = { rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/admin"] }], sitemap: "https://ignition-x.com/sitemap.xml" };
const closed = { rules: { userAgent: "*", disallow: "/" } };
assert.deepEqual(robotsFor("ignition-x.com"), open);
assert.deepEqual(robotsFor("www.ignition-x.com"), open);
assert.deepEqual(robotsFor("lock.ignition-x.com"), open);
assert.deepEqual(robotsFor("swap.ignition-x.com:443"), open);
assert.deepEqual(robotsFor("bridge.ignition-x.com"), open);
assert.deepEqual(robotsFor("localhost:3000"), open);
assert.deepEqual(robotsFor("monitor.ignition-x.com"), closed);
assert.deepEqual(robotsFor("evil.example.com"), closed);
assert.deepEqual(robotsFor(""), closed);
console.log("robots: all ok");
