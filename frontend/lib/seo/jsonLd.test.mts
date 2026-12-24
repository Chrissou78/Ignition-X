import assert from "node:assert/strict";
import { siteJsonLd, X_URL } from "./jsonLd.js";

const [org, site] = siteJsonLd() as Array<Record<string, unknown>>;
assert.equal(X_URL, "https://x.com/IgnitionXLP");
assert.equal(org["@type"], "Organization");
assert.equal(org.name, "Ignition X");
assert.equal(org.url, "https://ignition-x.com");
assert.equal(org.logo, "https://ignition-x.com/brand/ignitionx-logo-512.png");
assert.deepEqual(org.sameAs, ["https://x.com/IgnitionXLP"]);
assert.equal(site["@type"], "WebSite");
assert.equal(site.name, "Ignition X");
assert.equal(site.url, "https://ignition-x.com");
assert.equal(org["@context"], "https://schema.org");
console.log("jsonLd: all ok");
