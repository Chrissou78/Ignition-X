// lib/moontok.ts
//
// The Moontok listing check, minus the fetch. Lives here rather than in the
// route because a Next.js route module may only export HTTP handlers and a
// fixed set of config keys — exporting a parser from one fails the build.
// Being a plain module also makes it testable without a server
// (lib/moontokParse.test.mts).
//
// Is this token indexed on Moontok? Answered by reading Moontok's own token
// page, because Moontok publishes no API — probed /api/coins, /api/v1/coins
// and api.moontok.io on 2026-08-22, all 404, and there is no sitemap.
//
// SO THIS IS A SCRAPE, and it is written to fail safely rather than to be
// clever. Three things make it survivable:
//
//  1. Detection is POSITIVE, never by absence. Moontok's page ships every
//     state string in its bundle — "not on Moontok yet", "Liquidity pair not
//     found" and "Claim Moon Profile" all appear in the HTML of a LISTED
//     token's page too, verified byte-for-byte against a listed and an
//     unlisted token. A naive body-text `includes()` would have reported
//     every token as unlisted while looking like it worked.
//
//     The <title> is the one thing that differs, because it is rendered per
//     token on the server:
//       listed   -> "CHUMP/WETH $0.01148 - Chump Coin price & chart | Moontok"
//       unlisted -> "Robinhood token 0xcC14…3E453 | Moontok"
//     So we require the positive marker "price & chart". Validated against
//     four listed and four unlisted tokens.
//
//  2. It fails CLOSED. Any error, timeout, markup change or unexpected shape
//     answers "not listed". A badge that appears when the check breaks is
//     worse than one that quietly stops appearing.
//
//  3. It is cached hard and never persisted. Unlike dex_paid — where paying
//     Dexscreener is irreversible, so that flag latches in the database and
//     never re-checks — a Moontok listing can be REMOVED when a pool is
//     drained or de-indexed. Latching it would leave a permanent badge on a
//     token that had been dropped, so this stays a live read behind a cache.
// A real browser UA: Moontok's edge serves the prerendered page to this and
// we depend on server-rendered markup, not on executing their JavaScript.

export interface MoontokResult {
  listed: boolean;
  /** "CHUMP/WETH" when listed. */
  pair: string | null;
  /** The project name Moontok shows, e.g. "Chump Coin". */
  name: string | null;
  /** Their page for this token — worth linking to whether listed or not, as
   *  the unlisted page is where a project claims its Moon Profile. */
  url: string | null;
}

export const NOT_LISTED: MoontokResult = { listed: false, pair: null, name: null, url: null };

/**
 * Pull the state out of the page title.
 *
 * Listed:   "CHUMP/WETH $0.01148 - Chump Coin price &amp; chart | Moontok"
 * Unlisted: "Robinhood token 0xcC14…3E453 | Moontok"
 */
export function parseMoontokTitle(html: string, url: string): MoontokResult {
  const match = html.match(/<title[^>]*>([^<]*)</i);
  if (!match) return NOT_LISTED;

  const title = match[1].replace(/&amp;/g, "&").trim();
  // The positive marker. Absence means "not listed" OR "they changed their
  // markup" — deliberately conflated, because both should hide the badge.
  if (!/\bprice & chart\b/i.test(title)) return { ...NOT_LISTED, url };

  // "PAIR $price - Name price & chart | Moontok" — pair is up to the first
  // space, name sits between the dash and the marker. Both are decoration;
  // a parse failure here must not undo the `listed` result above.
  const pair = title.split(/\s/)[0] || null;
  const nameMatch = title.match(/-\s*(.+?)\s+price & chart/i);

  return { listed: true, pair, name: nameMatch ? nameMatch[1] : null, url };
}

