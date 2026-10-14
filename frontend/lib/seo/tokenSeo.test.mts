import assert from "node:assert/strict";
import { toTokenSeo, tokenTitle, tokenDescription, type TokenSeoRow } from "./tokenSeo.js";

const now = Date.parse("2026-10-14T12:00:00Z");
const base: TokenSeoRow = {
  name: "Sports Brackets", symbol: "BRACKETS", token_address: "0x5E453647539D4DD766D7C4c3D6CE589900D39415",
  version: 1, pair_symbol: null, base_dest: null, fee_mode: "stakers", creator_tax_bps: null, stealth_until: null,
  timestamp: "2026-08-04T10:00:00Z", hidden: false, description: null, logo_url: "https://x/logo.png",
};

const t = toTokenSeo(base, now)!;
assert.equal(tokenTitle(t), "Sports Brackets ($BRACKETS)");
assert.equal(tokenDescription(t, "Robinhood Chain"), "Trade $BRACKETS on Robinhood Chain. Pair ETH, fees go to stakers, liquidity locked for good.");

// V2 burn launch with a pair and tax.
const v2 = toTokenSeo({ ...base, version: 2, pair_symbol: "USDG", base_dest: 2, fee_mode: null, creator_tax_bps: 100 }, now)!;
assert.equal(v2.pair, "USDG");
assert.equal(v2.feeMode, "burn");
assert.equal(v2.taxBps, 100);
assert.equal(tokenDescription(v2, "Robinhood Chain"), "Trade $BRACKETS on Robinhood Chain. Pair USDG, fees buy back and burn the token, 1% creator tax, liquidity locked for good.");

// Unknown destination: the fee clause is left out.
const unk = toTokenSeo({ ...base, fee_mode: null }, now)!;
assert.equal(tokenDescription(unk, "Robinhood Chain"), "Trade $BRACKETS on Robinhood Chain. Pair ETH, liquidity locked for good.");

// Own description wins, whitespace collapsed, cut at a word boundary to at most 160 characters with an ellipsis.
const long = "Word ".repeat(60).trim();
const own = tokenDescription(toTokenSeo({ ...base, description: `  Meme   plus\nreal utility. ${long}` }, now)!, "Robinhood Chain");
assert.ok(own.startsWith("Meme plus real utility. Word"));
assert.ok(own.length <= 160, `length ${own.length}`);
assert.ok(own.endsWith("…"));
assert.equal(tokenDescription(toTokenSeo({ ...base, description: "Short and sweet." }, now)!, "Robinhood Chain"), "Short and sweet.");

// Hidden and in-stealth launches are not public; a V2 window that has ended is.
assert.equal(toTokenSeo({ ...base, hidden: true }, now), null);
assert.equal(toTokenSeo({ ...base, version: 2, stealth_until: "2026-10-14T12:30:00Z" }, now), null);
assert.ok(toTokenSeo({ ...base, version: 2, stealth_until: "2026-10-14T11:30:00Z" }, now));
// A V1 row ignores stealth_until; an unparseable window does not hide forever.
assert.ok(toTokenSeo({ ...base, version: 1, stealth_until: "2026-10-14T12:30:00Z" }, now));
assert.ok(toTokenSeo({ ...base, version: 2, stealth_until: "not a date" }, now));
console.log("tokenSeo: all ok");
