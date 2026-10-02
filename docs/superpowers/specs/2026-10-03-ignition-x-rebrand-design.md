# Rebrand: HoodXchange → Ignition X — design

Date: 2026-10-03 · Status: decisions approved in chat.

## Decisions

| Topic | Decision |
|---|---|
| Name | **Ignition X** everywhere users see it (site, docs, bots, emails, metadata). "HoodXchange"/"HoodX" removed. |
| Logo | The round badge (`frontend/public/brand/source/ignitionx-badge.webp`, 1024², white outside the circle) cut to a transparent circle for every logo/icon size; the wide banner (`ignitionx-banner.webp`, 1280×699) for the hero and social previews. |
| Colours | **Electric blue** from the logo's glow becomes the brand accent, replacing the green brand accents (headline highlight, glows, badges, focus rings, brand buttons' glow). **Green stays only for up/buy/gain**, red for down/sell. The steel/chrome base stays. |
| Domain | **ignition-x.com.** The launchpad and its feature subdomains (swap., create., stake., …), **supabase.** and **mail.** move to it. |
| Old domain | **hoodxchange.com stops serving the launchpad** (no redirect). Its other projects (settlx., regsymp-v2., …) stay on hoodxchange.com for now, so the domain stays registered. |
| Email | mailcow hosts **@ignition-x.com** (MX, SPF, DKIM, DMARC); the site's contact address becomes @ignition-x.com. |
| Scope | Website + docs, both bots' interfaces (WhaleGate buy bot, bump bot), the V2 contracts (done: commit 9faed14), and repo/internal names. |

## What does NOT change
- Deployed V1 contracts and their source (immutable on-chain names; V1's build must stay byte-identical).
- Database table/column names, environment-variable names, PM2 process names (`hoodxchange`, `hoodxchange-indexer`, `hoodxchange-probets`) — renaming them breaks running services for no visible gain; a later, separate change if wanted.
- Token logos/banners: stored on Pinata IPFS (`green-cheerful-antelope-843.mypinata.cloud`), not on our domain — unaffected. No NFT collections exist yet.
- The GitHub repository name.

## Components

1. **Brand assets** — a reproducible script (`scripts/gen-brand-assets.py`) producing: transparent circular badge PNG/WebP at 512/256/192/64/32, `favicon.ico` (16/32/48), `apple-touch-icon.png` (180), Android/PWA icons, the OG/Twitter image 1200×630 from the banner, a hero banner WebP, and an updated `manifest.webmanifest`/`browserconfig.xml` (name "Ignition X", theme colour). Old HoodX logo assets are removed from `public/` once nothing references them.
2. **Colour tokens** — new Tailwind tokens for the blue accent (sampled from the logo glow; base, lite, deep, glow shadow, gradient), and a `.text-ignite` metallic-blue headline style replacing `.text-hodl`'s green. Every brand use of green moves to the blue tokens; semantic green (price up, buy tab, gains, success) is left as is. The change is an explicit audit list, not a blind replace.
3. **Text & domain** — `ROOT_DOMAIN` in `frontend/lib/routes.ts` → `ignition-x.com`; every user-visible "HoodXchange" → "Ignition X"; page titles, meta descriptions, OG/Twitter tags, `metadataBase`, sitemap, robots, the docs page, contact email, footer, disclaimers.
4. **Internal names** — package names, README, internal identifiers and comments in the frontend and indexer that carry the old brand (not DB/env/PM2 names); operator docs in `docs/` updated to the new domain where they describe the live setup.
5. **Bots** — `D:/Sermium/HoodX/HoodXWhaleGate` and `D:/Sermium/HoodX/HoodXBumpBot`: name, logo, colours (blue accent) and links in their dashboards and messages; their public URLs move to ignition-x.com subdomains (operator sets DNS/Caddy).
6. **Infrastructure runbook** — `docs/ignition-x-migration.md`: DNS records, Caddy sites, the Supabase public-URL switch (Supabase's own `SITE_URL`/`API_EXTERNAL_URL` and every app's `SUPABASE_URL`), mailcow domain + DKIM + mailboxes + the certificate-sync script for `mail.ignition-x.com`, the cut-over order (new hosts up and verified before the old launchpad hosts are removed), and a verification checklist.

## Order of cut-over (operator)
1. DNS for ignition-x.com (root, www, feature subdomains, supabase., mail., autodiscover./autoconfig., MX/SPF/DKIM/DMARC).
2. Caddy: add ignition-x.com sites alongside the existing ones; Caddy obtains certificates.
3. Supabase: add the new public URL, switch apps' `SUPABASE_URL` and rebuild/restart (frontend, indexer, probets worker, bots) — in one window.
4. mailcow: add the domain, DKIM, mailboxes; cert-sync for mail.ignition-x.com.
5. Deploy the rebranded frontend and bots.
6. Remove the launchpad's hoodxchange.com hosts from Caddy (keep other projects).

## Testing
- Frontend: type-check; a grep gate (no "HoodXchange"/"hoodxchange.com" left in user-facing frontend source except deliberate mentions); browser check of home, create, token, stake, bet, docs at desktop and mobile in light of the new colours; favicon/manifest/OG served.
- Bots: their own tests/linters; dashboards render with the new brand.
- Infra: the runbook's checklist (each host serves the right app over HTTPS; mail TLS on 993/465/587 for mail.ignition-x.com; SPF/DKIM/DMARC pass with a test mail).
