# Rebrand: HoodXchange → Ignition X — design

Date: 2026-10-03 · Status: decisions approved in chat.

## Decisions

| Topic | Decision |
|---|---|
| Name | **Ignition X** everywhere users see it (site, docs, bots, emails, metadata). "HoodXchange"/"HoodX" removed. |
| Logo | The round badge (`frontend/public/brand/source/ignitionx-badge.webp`, 1024², white outside the circle) cut to a transparent circle for every logo/icon size; the wide banner (`ignitionx-banner.webp`, 1280×699) for the hero and social previews. |
| Colours | **Electric blue** from the logo's glow becomes the brand accent, replacing the green brand accents (headline highlight, glows, badges, focus rings, brand buttons' glow). **Green stays only for up/buy/gain**, red for down/sell. The steel/chrome base stays. |
| Domain | **ignition-x.com.** The launchpad and its feature subdomains (swap., create., stake., …), **supabase.** and **mail.** move to it. |
| Old domain | *(superseded 2026-10-03, see "Deployment strategy (revised)" below)* **hoodxchange.com stops serving the launchpad** (no redirect). Its other projects (settlx., regsymp-v2., …) stay on hoodxchange.com for now, so the domain stays registered. |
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

## Order of cut-over (operator) — superseded by "Deployment strategy (revised 2026-10-03)" below; this order now describes phase 2 only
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

## Deployment strategy (revised 2026-10-03)

Supersedes the "Old domain" row and the cut-over order above. Operator decisions: a **parallel install first, retirement later**; `docs/ignition-x-migration.md` is organised accordingly.

**Phase 1 — parallel install (now).**
- hoodxchange.com keeps running **unchanged**: `~/hoodxchange` stays on `main`; PM2 `hoodxchange`, `hoodxchange-indexer`, `hoodxchange-probets` untouched.
- Ignition X is a **second install on the same VPS**: new checkout `~/ignitionx` (branch `ignitionx`), own build, PM2 `ignitionx` on port 3001, own Caddy sites for ignition-x.com, www and the ten feature subdomains. Its frontend `.env.local` is a copy of hoodxchange's; only `NEXT_PUBLIC_SUPABASE_URL` differs.
- **Database shared** (same Supabase, same tables) through a new Caddy host `supabase.ignition-x.com` proxying the same `localhost:8000`. Supabase's own `.env` is unchanged (the frontend does not use Supabase Auth, so the alias is enough).
- **One indexer and one PROBETS worker — the existing ones** from `~/hoodxchange`. None is started from `~/ignitionx` (two would double-write the shared DB).
- DNS for ignition-x.com: `A @`, `A *` (wildcard) and `A www` to 51.222.138.222, plus matching `AAAA` to 2607:5300:205:200::6234 (IPv6 verified on the server); OVH's default parking records are deleted first.
- **Bots switched to Ignition X now** (`sign.ignition-x.com`, `bump.ignition-x.com`), serving users of both sites; the old bot hosts are removed once the new ones are verified.
- **Mail:** mailcow gets ignition-x.com as a **second domain**; the server name stays `mail.hoodxchange.com` (hostname, certificate, PTR, cert-sync unchanged). MX `mail.hoodxchange.com`, SPF `v=spf1 mx a:mail.hoodxchange.com ~all`, DMARC, DKIM (selector `dkim`).
- Third-party allow-lists (Reown, MoonPay, LI.FI) gain the ignition-x.com domains. The Telegram swap Mini App URL stays on swap.hoodxchange.com (the Telegram bot process, `indexer/src/telegramBot.ts`, runs `main`'s code; it is a separate PM2 process from the indexer).
- Updates: hoodxchange via `git pull` on `main`; Ignition X via `git pull` on `ignitionx`, build, `pm2 restart ignitionx`. Hotfixes go to `main` and are merged into `ignitionx`.
- Rollback is trivial: remove the new Caddy blocks, stop `ignitionx`.

**Phase 2 — retire hoodxchange (later, once Ignition X is stable).** Merge `ignitionx` into `main`; the indexer and PROBETS worker move to the Ignition X checkout; Supabase's public URL switches; mailcow's hostname moves to `mail.ignition-x.com` (cert-sync, PTR, @hoodxchange.com mail gate); the Telegram Mini App URL moves to swap.ignition-x.com; the launchpad's hoodxchange.com Caddy hosts are removed (settlx., regsymp-v2. etc. stay); final verification.
