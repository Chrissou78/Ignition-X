// Run: npx tsx src/lib/launchMetadataFill.test.ts
import assert from "node:assert/strict";
import { fillPatch, isSafeUrl, onChainColumns, safeUrlOrNull } from "./launchMetadataFill.js";

// URL check: https only.
assert.equal(isSafeUrl("https://example.com/a"), true);
for (const bad of ["javascript:alert(1)", "data:text/html,<script>1</script>", "http://example.com", "ftp://x.com", "//x.com", "@handle", "", "not a url", null, undefined, 5]) {
  assert.equal(isSafeUrl(bad as unknown), false, `rejects ${String(bad)}`);
}
assert.equal(isSafeUrl("https://" + "a".repeat(2050)), false, "over 2048");
assert.equal(safeUrlOrNull("https://example.com"), "https://example.com");
assert.equal(safeUrlOrNull("https://example.com/" + "a".repeat(500)), null, "over 500");
assert.equal(safeUrlOrNull("javascript:alert(1)"), null);
assert.equal(safeUrlOrNull(""), null);
assert.equal(safeUrlOrNull(undefined), null);

const hostile = {
  logo: "data:image/png;base64,AAAA",
  description: "  from chain  ",
  socials: { website: "javascript:alert(1)", twitter: "http://x.com/a", telegram: "https://t.me/a", discord: "" },
};
assert.deepEqual(onChainColumns(hostile), {
  logo_url: null, description: "from chain", website_url: null, twitter_url: null, telegram_url: "https://t.me/a", discord_url: null,
});

const info = {
  logo: "https://img.example/logo.png",
  description: "on-chain text",
  socials: { website: "https://chain.example", twitter: "https://x.com/chain", telegram: "https://t.me/chain", discord: "https://discord.gg/chain" },
};
// A row with nothing in it is filled completely.
assert.deepEqual(fillPatch({ logo_url: null, description: null, website_url: null, twitter_url: null, telegram_url: null, discord_url: null }, info), {
  logo_url: info.logo, description: "on-chain text", website_url: "https://chain.example", twitter_url: "https://x.com/chain",
  telegram_url: "https://t.me/chain", discord_url: "https://discord.gg/chain",
});
// A creator's or admin's edits survive: only the null columns are touched, even when the value differs.
assert.deepEqual(
  fillPatch({ logo_url: null, description: "edited by creator", website_url: "https://creator.example", twitter_url: null, telegram_url: null, discord_url: "" }, info),
  { logo_url: info.logo, twitter_url: "https://x.com/chain", telegram_url: "https://t.me/chain" },
);
// An empty string is a value someone saved, not a gap; a full row yields nothing.
assert.deepEqual(fillPatch({ logo_url: "", description: "", website_url: "", twitter_url: "", telegram_url: "", discord_url: "" }, info), {});
// Unsafe on-chain values are never written, even into null columns.
assert.deepEqual(fillPatch({ logo_url: null, website_url: null }, hostile), { description: "from chain", telegram_url: "https://t.me/a" });
console.log("launchMetadataFill: ok");
