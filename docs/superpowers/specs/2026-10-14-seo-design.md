# Search engine visibility (SEO) — design

Date: 2026-10-14. Branch: `ignitionx`. Status: approved in conversation ("yes go ahead"; subdomains are canonical:
"lock.ignition-x.com").

## Why

Today Google can index almost nothing beyond the home page:
- `app/sitemap.ts` lists `ignition-x.com/4663/<feature>`, but `middleware.ts` 308-redirects those paths to
  `<feature>.ignition-x.com`, and `app/robots.ts` disallows every subdomain. Sitemap → redirect → blocked.
- Every page shares the root layout's title and description (the pages are client components and set none).
- Token pages share the generic share card, so a token link posted on X or Telegram shows the platform banner.
- `ignition-x.com/` redirects to `/robinhood`, which redirects again to `/4663` (two hops, through the name slug that
  was reported as impersonation).
- No structured data, no link from the site to x.com/IgnitionXLP.

## Decisions

| Question | Decision |
|---|---|
| Canonical URL of a feature page | Its subdomain: `https://lock.ignition-x.com` (default chain; another chain adds `/<routeSlug>`, as `featureHref` already builds). |
| Everything else | Apex paths: `https://ignition-x.com/4663`, `/4663/token/<address>`, `/4663/calculator`, `/docs`, `/disclaimer`. |
| Scope | All of: robots, sitemap, per-page metadata and canonicals, token / NFT collection / RWA campaign metadata, token share image, JSON-LD, X link. |

Feature subdomains (from `CHAIN_FEATURES` in `middleware.ts`): swap, disperse, create, pool, leaderboard, stake, rwa,
nft, lock, bet.

## Design

### 1. Crawling and canonical URLs
- `app/robots.ts`: on the apex **and on the feature subdomains** allow `/`, disallow `/api/` and `/admin`, and name the
  one sitemap `https://ignition-x.com/sitemap.xml` (the sitemaps protocol accepts cross-host sitemap entries when
  the host's robots.txt points at the sitemap). Any other host served by this app keeps `disallow: /`.
- A shared helper `frontend/lib/seo/canonical.ts` builds absolute canonical URLs:
  `featureCanonical(feature, chain)` → `https://<feature>.ignition-x.com[/<routeSlug> unless default chain][/rest]`;
  `apexCanonical(path)` → `https://ignition-x.com<path>`. Uses `routeSlug`, never the name slug.
- Every indexable page sets `alternates.canonical` to its canonical URL, so the subdomain page and its apex-path twin
  are never treated as duplicates.
- `app/page.tsx` redirects `/` straight to `/<routeSlug of the default chain>` (one hop).
- `noindex` (robots metadata `index: false`): `/admin/**`, `/kyc`, `/[chain]/dev/**`, `/[chain]/bet/admin`,
  `/[chain]/nft/create`, `/[chain]/rwa/create`, and every page of a testnet chain.

### 2. Per-page titles and descriptions
- Client pages cannot export metadata, so each route folder gets a server `layout.tsx` that exports `metadata`
  (static pages) or `generateMetadata` (needs the chain for the canonical). Page components are not changed.
- The root layout's title template stays `%s | Ignition X` (check `app/layout.tsx`; adapt to its existing template).
- Each page sets: title, description (150–160 characters), canonical, and Open Graph / Twitter title and description
  (image inherits the site default `/brand/og-1200x630.jpg` unless the page has its own).
- Copy lives in one file `frontend/lib/seo/pageCopy.ts` (title + description per route key) so it is reviewed in one
  place. Copy follows the project's plain-language style and the facts in the home page (no mempool, 1% fee split,
  liquidity locked for good, pairs ETH / USDG / cbBTC / SPY / NVDA / COIN / TSLA / AAPL).

Routes covered: board (`/[chain]`), create, swap, pool, stake, lock, leaderboard, disperse, calculator, bet, nft,
nft/marketplace, rwa, docs (existing disclaimer metadata kept, canonical added).

### 3. Token, NFT collection and RWA campaign pages
- `app/[chain]/token/[address]/layout.tsx` `generateMetadata` reads, server side with the anon client, the launch
  (`launches` + `launch_metadata` + `hidden_launches`), cached 300 s:
  - title `"<name> ($<SYMBOL>)"`; description = the token's own description trimmed to 160 characters, else
    `"Trade $<SYMBOL> on Robinhood Chain. Pair <PAIR>, fees go to <destination>, liquidity locked for good."`;
  - canonical `https://ignition-x.com/<routeSlug>/token/<checksummed address>`;
  - unknown, admin-hidden, or still-in-stealth launch → generic title, `noindex`, no token data in the metadata.
- `app/[chain]/token/[address]/opengraph-image.tsx` (and Twitter reuses it): `next/og` `ImageResponse` 1200×630 in the
  brand style (dark background, Ignition X logo): token logo, name, ticker, pair, market cap (USD when a price is
  known, else ETH), "Fees go to stakers / creator / burn", creator tax if any. Same hidden/stealth rule → the site's
  default image. Data cached 300 s; a failed fetch or missing logo falls back to a text-only card, never an error.
- NFT collection (`/[chain]/nft/collection/[address]`) and RWA campaign (`/[chain]/rwa/campaign/[address]`):
  `generateMetadata` with name + description from `nft_collections` / `music_campaigns`, canonical on the `nft.` /
  `rwa.` subdomain, default image.

### 4. Sitemap and structured data
- `app/sitemap.ts` (revalidate 3600 s) lists: the apex board, docs, disclaimer, calculator; every feature subdomain
  root; every public token (not hidden, not in stealth) with `lastModified` = its last activity (falls back to launch
  time); every NFT collection and RWA campaign. Mainnet chains only. A failed query drops that group, never the
  whole sitemap.
- JSON-LD in the root layout: `Organization` (name "Ignition X", url, logo `/brand/ignitionx-logo-512.png`,
  `sameAs: ["https://x.com/IgnitionXLP"]`) and `WebSite` (name "Ignition X", url `https://ignition-x.com`).
- The site footer (`components/ui/SiteDisclaimer.tsx` or wherever the footer renders) gets an X link to
  `https://x.com/IgnitionXLP` (`rel="me noopener"`).

## Testing
- Unit tests (standalone `npx tsx` scripts like the home page's): canonical helper (default and non-default chain,
  rest paths, checksummed token address), token description builder (own description, fallback, trimming), the
  hidden/stealth rule, robots output per host (apex, feature subdomain, unknown host).
- `npx tsc --noEmit`, `npm run build`.
- In the local preview: view source of board, lock, token pages for title, description, canonical and robots meta;
  fetch `/robots.txt` and `/sitemap.xml`; open the token OG image URL; validate JSON-LD shape.

## After deploy (operator)
- Google Search Console: add `ignition-x.com` as a **Domain** property (one DNS TXT record covers all subdomains),
  submit `https://ignition-x.com/sitemap.xml`.
- Share a token link in Telegram / X to check the card (X card validator caches; first fetch may lag).

## Out of scope
- Blog or content pages, translations, paid SEO tooling.
- Changing redirects between apex paths and subdomains.
- Token-level JSON-LD.

## Changes made during planning
- The token share image shows logo, name, ticker, pair, where fees go and the creator tax, but **no market cap**:
  X and Telegram cache a card for days, so a price on it would soon be wrong, and the server has no price source
  without on-chain reads.
- RWA (music revenue shares) is still "coming soon" on the home page, so `/[chain]/rwa/**` is `noindex` and RWA
  campaigns are not in the sitemap; they get metadata again when RWA launches.
- A token's sitemap `lastModified` is its launch time (no extra query per token).
- Predictions (bet) and NFT pages are admin-only for now (`components/AdminGate.tsx`): every visitor but an admin
  sees "admin-only". They are `noindex` and out of the sitemap like RWA, and NFT collections get no metadata of their
  own yet.
