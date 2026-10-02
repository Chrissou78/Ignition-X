# Ignition X Rebrand Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the HoodXchange brand with Ignition X across the website, docs, bots and internal names, move the launchpad to ignition-x.com with an electric-blue accent, and give the operator a precise infrastructure cut-over runbook.

**Architecture:** Assets come from one reproducible Python script; colours from new Tailwind tokens applied through an explicit audit (brand green → blue, semantic green kept); text and domain through a sweep gated by a grep check; bots in their own repos; infrastructure as an operator runbook (DNS, Caddy, Supabase URL switch, mailcow) with a verified order.

**Tech Stack:** Next.js 15 / Tailwind (frontend), Python + Pillow (assets), Node (bots), Caddy, mailcow, self-hosted Supabase.

**Spec:** `docs/superpowers/specs/2026-10-03-ignition-x-rebrand-design.md`

## Global Constraints

- New name **"Ignition X"** (two words, capital I and X) in prose and titles; **`ignition-x.com`** (lower-case) for the domain; code identifiers use `IgnitionX`/`ignitionx`.
- **Do not change:** V1 contracts and their source (`contracts/`), DB table/column names, environment-variable NAMES, PM2 process names, the GitHub repo name, token logo URLs (Pinata IPFS).
- Brand accent = electric blue sampled from the logo glow; **semantic green (up/buy/gain/success) and red (down/sell/error) stay**.
- The badge source is `frontend/public/brand/source/ignitionx-badge.webp` (1024², white corners — cut to a transparent circle); the banner source is `frontend/public/brand/source/ignitionx-banner.webp` (1280×699).
- Contact email becomes `contact@ignition-x.com` (operator creates the mailbox).
- After the rebrand, `grep -rIn "HoodXchange\|hoodxchange\|HoodX\b" frontend/app frontend/components frontend/lib frontend/hooks frontend/config frontend/public frontend/middleware.ts` must return nothing except entries listed as deliberate (e.g. a "formerly HoodXchange" note if the operator wants one — none by default).
- Never stage the unrelated working-tree changes (types/ethers-contracts, scripts/LaunchToken.standard-input.json, scripts/MSIMP-constructor-args.txt, frontend/tsconfig.tsbuildinfo, docs/superpowers/specs/2026-09-18-perp-platform-design.md). Commit on main; do not push.

## File Map
- Task 1: `scripts/gen-brand-assets.py` (new); `frontend/public/brand/*` (generated); `frontend/public/favicon.ico`, `apple-touch-icon.png`, icons, `manifest.webmanifest` (or `site.webmanifest`), `browserconfig.xml`; `frontend/app/layout.tsx` icon/OG references.
- Task 2: `frontend/tailwind.config.js`, `frontend/app/globals.css`, components using brand green (audit list in the report).
- Task 3: every frontend file with the old name/domain (51 files: `grep -rIl` list), `frontend/lib/routes.ts` (`ROOT_DOMAIN`), `frontend/app/layout.tsx`, `frontend/app/sitemap.ts`, `frontend/app/robots.ts`, `frontend/app/docs/page.tsx`, `frontend/components/Nav.tsx`, footer.
- Task 4: `frontend/package.json` name, `indexer/package.json` name, root `package.json` name/description if branded, `README*`, internal comments/identifiers in frontend/indexer, `docs/*.md` operator runbooks.
- Task 5: `D:/Sermium/HoodX/HoodXWhaleGate` (its own repo).
- Task 6: `D:/Sermium/HoodX/HoodXBumpBot` (its own repo).
- Task 7: `docs/ignition-x-migration.md` (new).

---

### Task 1: Brand assets from the new logo

- [ ] **Step 1:** Write `scripts/gen-brand-assets.py` (Pillow; follow `scripts/gen-logo-background.py` style). It must:
  - load the badge; build a circular alpha mask that removes the white outside the circle (detect the outer ring: the circle is centred, diameter ≈ 1000–1024 px — compute it by scanning for the outermost non-white pixels on the centre row/column; anti-alias the edge with a 2–3 px feather);
  - write transparent `frontend/public/brand/ignitionx-logo-{512,256,192,64,32}.png` and `-512.webp`, `-256.webp`; `frontend/public/favicon.ico` (16/32/48); `frontend/public/apple-touch-icon.png` (180, on the site background colour `#0A0D11`, not transparent — iOS renders transparency black/white unpredictably); Android/PWA `frontend/public/brand/icon-192.png`, `icon-512.png`, and a maskable `icon-maskable-512.png` (badge at 80% on `#0A0D11`);
  - write the social image `frontend/public/brand/og-1200x630.jpg` from the banner (cover-fit, centred, quality 88) and a hero `frontend/public/brand/ignitionx-banner-1600.webp`;
  - print every file written with its size.
- [ ] **Step 2:** Run it (Windows: use `D:\...` paths with Python). Inspect `ignitionx-logo-256.png` visually (Read the image) — clean circle, no white halo.
- [ ] **Step 3:** Point the site at the new assets: `frontend/app/layout.tsx` icons/OG/Twitter image, the manifest (name/short_name "Ignition X", icons, theme_color `#0A0D11`), `browserconfig.xml`; the header logo component (find where `/hx-art/logo/hx-logo.png` or similar is used: `grep -rn "hx-logo\|logo.png" frontend/app frontend/components`) and the home hero image. Remove the old HoodX logo files from `frontend/public` only after `grep` shows nothing references them (`git rm`).
- [ ] **Step 4:** `cd frontend && npx tsc --noEmit --incremental false -p .` clean; browser check (Browser pane, `.claude/launch.json` "hoodxchange-frontend"): header logo, favicon in the tab, home hero. Screenshot.
- [ ] **Step 5:** Commit `Ignition X: logo, icons and social image from the new badge and banner`.

### Task 2: Electric-blue accent

- [ ] **Step 1:** Sample the glow colours from the banner (Python: pixels in the engine flame and the blue light lines; report hex values). Pick tokens: `ignite` (base, e.g. ~#2F8CFF), `ignite-lite`, `ignite-deep`, a `grad-ignite` gradient, an `igniteGlow` shadow. Add them to `frontend/tailwind.config.js` alongside the existing tokens.
- [ ] **Step 2:** Replace `.text-hodl` in `frontend/app/globals.css` with `.text-ignite`: the same metallic-gradient + stepped drop-shadow technique, in blue (comment why, like the existing one). Update the home hero to use it.
- [ ] **Step 3:** Audit every use of green in `frontend/app` and `frontend/components` (`grep -rn "green" --include=*.tsx`): classify each as **brand** (accent, highlight, glow, decorative badge, focus ring, nav underline, link hover, "live" pulse dot, eyebrow labels) → switch to the blue tokens; or **semantic** (price up / 24h change positive, Buy tab/button `variant="signal"`, gains, success messages, "Stakers" pill, rewards bars, LP locked check) → keep. Write the full classified list in the report. `:focus-visible` outline in globals.css → blue.
- [ ] **Step 4:** Type-check; browser check home, token page, create page, stake, bet, docs at desktop and mobile; screenshots; confirm semantic green/red still read as up/down.
- [ ] **Step 5:** Commit `Ignition X: electric-blue brand accent; green kept for gains and buys`.

### Task 3: Name and domain across the site

- [ ] **Step 1:** `ROOT_DOMAIN` in `frontend/lib/routes.ts` → `"ignition-x.com"`; check `middleware.ts` and any host parsing for hard-coded `hoodxchange` (subdomain detection must work for `*.ignition-x.com`, and localhost dev).
- [ ] **Step 2:** Sweep all user-visible strings: "HoodXchange"/"HoodX"/"Hood X" → "Ignition X"; `hoodxchange.com` → `ignition-x.com`; `@hoodxchange.com` emails → `contact@ignition-x.com` (or the matching mailbox). Include `layout.tsx` metadata (title template, description, `metadataBase`, OG/Twitter site/name), `sitemap.ts`, `robots.ts`, the docs page, Nav, footer, disclaimer, KYC page copy, error pages, toasts, share texts (X/Telegram share links), Dexscreener/explorer link labels if branded.
- [ ] **Step 3:** Copy that referenced the "Hood"/Robinhood pun (e.g. "Launchpad for the People", "King of the Hood") — list each occurrence in the report and propose the Ignition X equivalent; change only the brand name now (e.g. "King of the Hood" stays as a feature name unless the operator decides otherwise — record it as an open question in the report).
- [ ] **Step 4:** Gate: the grep in Global Constraints returns nothing; type-check; browser check; the generated `sitemap.xml`/`robots.txt` show ignition-x.com.
- [ ] **Step 5:** Commit `Ignition X: name and domain across the site`.

### Task 4: Internal names and operator docs

- [ ] **Step 1:** `frontend/package.json` name (e.g. `ignitionx-frontend`), `indexer/package.json` name, root `package.json` name/description; update the lockfiles' top-level name fields consistently (no dependency change).
- [ ] **Step 2:** Internal identifiers/comments in `frontend/` and `indexer/src` that carry the brand (not DB/env/PM2 names) → Ignition X. Indexer: any hard-coded `hoodxchange.com` URLs (e.g. links in Telegram messages, verification URLs) → ignition-x.com.
- [ ] **Step 3:** `docs/*.md` runbooks (`docs/probets-worker.md`, `docs/fee-modes-and-cto.md`, …): where they describe the live domain, use ignition-x.com; keep PM2 names and env-var names exactly as they are.
- [ ] **Step 4:** Root `npx hardhat test` still 182 (V1 untouched), `cd indexer && npm run test:launch` and `test:probets` pass, frontend type-check clean.
- [ ] **Step 5:** Commit `Ignition X: package and internal names, operator docs`.

### Task 5: WhaleGate (buy bot) rebrand — repo `D:/Sermium/HoodX/HoodXWhaleGate`

- [ ] **Step 1:** Read its structure (styles.css, public/index.html, web/src/main.jsx, bot message templates, config). Copy the generated logo assets it needs (from Task 1) into its public folder.
- [ ] **Step 2:** Name, logo, blue accent (same tokens as Task 2), links → ignition-x.com (including the board background it loads from the main site — update the URL), message texts. Keep env-var names.
- [ ] **Step 3:** Its tests/lint/build pass; render its dashboard locally if it has a dev server and screenshot.
- [ ] **Step 4:** Commit in that repo (`Ignition X rebrand`); do not push (the controller pushes after review).

### Task 6: Bump bot rebrand — repo `D:/Sermium/HoodX/HoodXBumpBot`

- [ ] Same as Task 5 for `brand.js` (THEME tokens → blue accent, `LOGO_URL`), `web.js`, dashboard pages, messages, `test/brand.test.mjs`. Serve the new logo at a NEW path (the old one was cached immutable). Tests pass. Commit; no push.

### Task 7: Infrastructure cut-over runbook — `docs/ignition-x-migration.md`

- [ ] **Step 1:** Write the runbook (read-only investigation of the repo, the Caddyfile content shared in chat — mail.hoodxchange.com proxies `https://127.0.0.1:8843`; supabase.hoodxchange.com proxies `localhost:8000`; the launchpad block lists the feature subdomains proxied to `localhost:3000` with `import maintenance` — and mailcow at `/home/ubuntu/mailcow-dockerized`, `SKIP_LETS_ENCRYPT=y`, cert sync via `/usr/local/bin/mailcow-cert-sync.sh` + `/etc/cron.d/mailcow-cert-sync`). Sections, each with exact commands/records and a verify step:
  1. DNS records for ignition-x.com: A `51.222.138.222` / AAAA `2607:5300:205:200::6234` for `@`, `www`, every feature subdomain (swap, disperse, create, stake, leaderboard, pool, bridge, rwa, nft, lock, bet — from `CHAIN_FEATURES` in `frontend/lib/routes.ts`), `supabase`, `mail`, `autodiscover`, `autoconfig`, and the bots' hosts; MX `10 mail.ignition-x.com`; SPF `v=spf1 mx -all`; DMARC `_dmarc` `v=DMARC1; p=quarantine; rua=mailto:postmaster@ignition-x.com`; DKIM from mailcow (step 4).
  2. Caddy: new site blocks for ignition-x.com mirroring the existing ones (root/www → 3000; feature subdomains → 3000 with the maintenance import; supabase → 8000; mail → 8843 with the same transport settings), `caddy validate`, reload, check certificates.
  3. Supabase public URL: the self-hosted Supabase `.env` (`SITE_URL`, `API_EXTERNAL_URL`, `SUPABASE_PUBLIC_URL`; locate its docker folder like mailcow's via `docker inspect`), restart; then switch `NEXT_PUBLIC_SUPABASE_URL` (frontend `.env.local`), `SUPABASE_URL` (indexer `.env`), the bots' envs — rebuild frontend, restart `hoodxchange`, `hoodxchange-indexer`, `hoodxchange-probets`, `whale-gate`, the bump bot — in one window; keep supabase.hoodxchange.com serving until every app is switched and verified, then remove it.
  4. mailcow: add domain ignition-x.com (UI), generate DKIM and publish it, create `contact@` and other mailboxes, alias old addresses if wanted; extend the cert-sync script to also copy `mail.ignition-x.com` once Caddy has its certificate (or switch `MAILCOW_HOSTNAME` to mail.ignition-x.com with `ADDITIONAL_SAN=mail.hoodxchange.com` and point the sync at the new certificate — choose one and give exact edits); test TLS on 993/465/587 and a test mail through mail-tester.
  5. Deploy the rebranded frontend and bots.
  6. Remove the launchpad's hoodxchange.com hostnames (root, www, feature subdomains, supabase., mail. once moved) from the Caddyfile, keep settlx./regsymp-v2./others; reload; verify the other projects still answer.
  7. Verification checklist (each URL + expected result) and a rollback note per step.
- [ ] **Step 2:** Commit `Ignition X: infrastructure cut-over runbook`.
