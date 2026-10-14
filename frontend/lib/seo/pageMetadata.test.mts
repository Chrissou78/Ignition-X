import assert from "node:assert/strict";
import { PAGE_COPY, buildPageMetadata, noindexMetadata, withTitleTemplate, DEFAULT_OG_IMAGE } from "./pageMetadata.js";

for (const [key, c] of Object.entries(PAGE_COPY)) {
  assert.ok(c.title.length > 0 && c.title.length <= 60, `${key} title length ${c.title.length}`);
  assert.ok(!c.title.includes("Ignition X") || key === "board", `${key} title must not repeat the brand (template adds it)`);
  assert.ok(c.description.length >= 100 && c.description.length <= 160, `${key} description length ${c.description.length}`);
}

const m = buildPageMetadata("lock", "https://lock.ignition-x.com");
assert.equal(m.title, PAGE_COPY.lock.title);
assert.equal(m.description, PAGE_COPY.lock.description);
assert.deepEqual(m.alternates, { canonical: "https://lock.ignition-x.com" });
assert.deepEqual(m.robots, { index: true, follow: true });
const og = m.openGraph as { images: unknown[]; url: string; title: string };
assert.deepEqual(og.images, [DEFAULT_OG_IMAGE]);
assert.equal(og.url, "https://lock.ignition-x.com");
assert.equal(og.title, `${PAGE_COPY.lock.title} | Ignition X`);
const tw = m.twitter as { images: unknown[]; card: string };
assert.deepEqual(tw.images, [DEFAULT_OG_IMAGE.url]);
assert.equal(tw.card, "summary_large_image");

const n = buildPageMetadata("rwa", null, { noindex: true });
assert.deepEqual(n.robots, { index: false, follow: false });
assert.equal(n.alternates, undefined);

const t = withTitleTemplate("lock", buildPageMetadata("lock", "https://lock.ignition-x.com"));
assert.deepEqual(t.title, { absolute: `${PAGE_COPY.lock.title} | Ignition X`, template: "%s | Ignition X" });
assert.deepEqual(t.alternates, { canonical: "https://lock.ignition-x.com" });

const x = noindexMetadata("bet");
assert.deepEqual(x.robots, { index: false, follow: false });
assert.deepEqual(x.alternates, { canonical: null });
assert.deepEqual(x.title, { absolute: `${PAGE_COPY.bet.title} | Ignition X`, template: "%s | Ignition X" });
assert.equal(x.description, PAGE_COPY.bet.description);
assert.equal((x.openGraph as { url?: string }).url, undefined);
console.log("pageMetadata: all ok");
