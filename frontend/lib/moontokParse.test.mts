// Run: npx tsx lib/moontokParse.test.mts
// Checks the title parser against REAL captured Moontok markup, plus the
// degradation cases. Titles below are verbatim from moontok.io on 2026-08-22.
import { parseMoontokTitle } from "./moontok.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const page = (title: string) =>
  // The body deliberately carries EVERY state string, exactly as the real
  // pages do — this is what defeats a naive includes() check.
  `<html><head><title>${title}</title></head><body>` +
  `not on Moontok yet Liquidity pair not found Claim Moon Profile isn't indexed` +
  `</body></html>`;
const URL = "https://moontok.io/en/robinhood/0xabc";

console.log("\nListed tokens are recognised");
{
  const r = parseMoontokTitle(page("CHUMP/WETH $0.01148 - Chump Coin price &amp; chart | Moontok"), URL);
  check("listed", r.listed);
  check("pair extracted", r.pair === "CHUMP/WETH", String(r.pair));
  check("name extracted", r.name === "Chump Coin", String(r.name));
  check("url passed through", r.url === URL);

  // Subscript-zero prices and multi-word names must not break it.
  const r2 = parseMoontokTitle(page("COOLCAT/WETH $0.0₄6986 - The Coolest Cat price &amp; chart | Moontok"), URL);
  check("odd price notation is fine", r2.listed && r2.pair === "COOLCAT/WETH", String(r2.pair));
  check("multi-word name", r2.name === "The Coolest Cat", String(r2.name));
}

console.log("\nUnlisted tokens are recognised despite the body saying everything");
{
  const r = parseMoontokTitle(page("Robinhood token 0xcC14…3E453 | Moontok"), URL);
  check("not listed", !r.listed);
  check("no pair invented", r.pair === null);
  // The url is still returned: that page is where a project claims its profile.
  check("url still returned", r.url === URL);
}

console.log("\nIt fails CLOSED, never open");
{
  check("no title at all", !parseMoontokTitle("<html><body>whatever</body></html>", URL).listed);
  check("empty document", !parseMoontokTitle("", URL).listed);
  check("their markup changed", !parseMoontokTitle(page("Some New Layout | Moontok"), URL).listed);
  check("a Cloudflare challenge page", !parseMoontokTitle(page("Just a moment..."), URL).listed);
  // The decisive one: body text alone must never be enough.
  check(
    "body markers alone do not make it listed",
    !parseMoontokTitle("<title>Robinhood token 0x1…2 | Moontok</title>price & chart", URL).listed
  );
}

console.log("\nThe marker is matched on the title only, unescaped or not");
{
  check("raw ampersand", parseMoontokTitle(page("A/B $1 - N price & chart | Moontok"), URL).listed);
  check("escaped ampersand", parseMoontokTitle(page("A/B $1 - N price &amp; chart | Moontok"), URL).listed);
  check("case insensitive", parseMoontokTitle(page("A/B $1 - N PRICE & CHART | Moontok"), URL).listed);
}

console.log(failures === 0 ? "\nAll Moontok parse checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
