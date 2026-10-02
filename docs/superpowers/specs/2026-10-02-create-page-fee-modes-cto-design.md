# Create page redesign, fee-mode pill, and CTO mode — design

Date: 2026-10-02 · Status: approved in chat ("yes go")

## Goal

1. A clearer, nicer **create-token page** (`/[chain]/create`), with every existing field kept, taking Pons's create
   page as the reference, and the unused **AI Launch Wizard removed**.
2. A **fee-mode pill** on every project card and token header — Stakers / Creator / CTO — next to the DexPaid badge.
3. **CTO mode**: when a project is rugged, an admin takes it over for the community — its LP fees go to stakers for
   good, the rugger's socials are replaced by the community's, and a public CTO badge with a reason is shown.

No contract changes. The deployed `LaunchFactory` already has the owner functions CTO needs.

## 1. Create page (layout A) and wizard removal

### Layout
Two columns on desktop (`lg:` and up), stacked on mobile (form first, then the summary card).

**Left — the form, three numbered sections** (each a `Panel` with a small numbered heading):
1. **Identity** — Logo (square, `ImagePicker`), Token name, Ticker (max 12, mono, uppercase), Description.
2. **Look & socials** — Banner (3:1, `ImagePicker`); Website, X/Twitter, Telegram, Discord (a 2-column grid with each
   field's platform icon as a prefix); **More links** — the existing extra-socials editor unchanged in behaviour
   (any `SOCIAL_PLATFORMS` platform, or Custom with a label up to 30 chars and an icon from `CUSTOM_SOCIAL_ICON_IDS`),
   restyled as rows with the platform icon.
3. **Launch** — First buy (ETH) with the "≈ N tokens (x% of supply)" estimate; **Where the LP fees go** as two
   selectable cards — **Stakers** (default) and **Creator** — keeping today's explanatory wording (half the token side
   burned, half the WETH side to the platform, the rest to stakers or to you minus 5% at claim; fixed at launch).

**Right — sticky "Your token" card** (`lg:sticky lg:top-28`):
- A live preview of how the token will appear: banner (or a neutral placeholder), round logo, name, `$TICKER`, social
  icons for every filled link, and the fee pill for the chosen mode.
- Summary rows: Paired with **ETH** · Trade fee **1%** · Liquidity **Locked forever** · Fees **To stakers / To
  creator** · Launch fee · First buy · Tokens received (when > 0) · **Total required** · Min wallet balance · Your
  balance.
- Errors and states (insufficient balance, cooldown remaining, upload/launch errors), then the **Launch token** button
  and the post-submit status/explorer link — the same states as today.

### Behaviour
Unchanged: the same state, validation, `createToken(name, symbol, firstBuyWei, 0n, info, creatorFees)` call, logo
upload before the tx, banner + metadata cache write after, and redirect to the token page. The page is split into
focused components under `frontend/components/create/` (sections, socials editor, preview card, summary) so the page
file holds state and the transaction only.

### Wizard removal
Delete: `app/[chain]/launch/page.tsx`, `app/[chain]/launch/[slug]/page.tsx`, `app/api/launch-ai/**` (including the
Stripe checkout/confirm-payment/webhook routes), `components/ProjectWebsitePreview.tsx`, `lib/aiText.ts`,
`lib/launchPricing.ts`, `lib/projectDrafts.ts` — after checking each has no other importer. Remove the "Launch" nav
entry (`components/Nav.tsx`), the `launch` feature from `lib/routes.ts` (`CHAIN_FEATURES`, `launchProjectHref`) and
`middleware.ts`, and any links to `/launch`. Remove wizard-only env vars from `.env.example` if listed. The
`project_drafts` table is left in place (7 test drafts from 2026-08-01, never launched, all payments 0).

## 2. Fee-mode pill

### Data
New columns on `public.launches`:
- `fee_mode text check (fee_mode in ('stakers','creator'))` — where the position's fees go now.
- `cto_at timestamptz`, `cto_reason text` — set once, by the CTO flow.
- `cto_previous_socials jsonb` — the replaced metadata, kept for the record (not shown publicly).

`fee_mode` is filled by the **indexer** from two LaunchFactory events:
- `LaunchRewardMode(uint256 indexed positionId, address indexed token, bool creatorFees, address rewardTarget)` →
  `creator` if `creatorFees` else `stakers`.
- `PositionRewardTargetChanged(uint256 indexed positionId, address newTarget)` → `stakers` if `newTarget` equals the
  factory's `stakingPoolOf(token)`, else `creator` if it equals `creatorFeeVaultOf(token)` (read on-chain at that
  block or latest).

A one-off **backfill script** (`indexer/scripts/backfill-fee-mode.ts`) sets `fee_mode` for every existing launch by
reading on-chain: FeeLocker `positions(positionId).stakingPool` compared with `stakingPoolOf` / `creatorFeeVaultOf`.
Launches from factories that predate creator mode are `stakers`. Rows whose target matches neither are reported, not
guessed.

### Display
A small pill, the same size and placement as DexPaid, on `TokenCard`, `KingOfTheHood` and `TokenHeader`:
- **Stakers** — green; tooltip "Trading fees pay holders who stake this token."
- **Creator** — silver; tooltip "Trading fees go to the creator's wallet."
- **CTO** — award-gold, replaces the mode pill; tooltip "Community takeover on {date}: {reason}. Fees now go to stakers."
- No pill when `fee_mode` is null (not yet indexed).

The launches query that feeds these components selects the new columns.

## 3. CTO mode (admin, one-way)

### Where
A **"Community takeover (CTO)"** block on the admin page's project detail, next to `RewardModePanel`
(`frontend/app/admin/page.tsx`), only for chains with a factory and only when the project is not already CTO.

### Flow
1. Admin enters a **reason** (required, 10–280 chars, public) and the **community's metadata**: description, website,
   X, Telegram, Discord, extra links (prefilled from the current `launch_metadata`).
2. **Tx 1 (if needed):** if `stakingPoolOf(token)` is zero, `deployRewardTargetFor(token, pool, positionId, false,
   0x0)` deploys and initialises a StakingPool. Skipped when one exists.
3. **Tx 2:** `setPositionRewardTarget(positionId, stakingPoolOf(token))`.
4. **Record:** the admin signs a per-action message (`verifyAdminAction`-style, kind `cto`, token, reason hash) and
   POSTs `/api/admin/cto`. The server:
   - refuses if `cto_at` is already set (one-way);
   - reads on-chain that FeeLocker `positions(positionId).stakingPool == stakingPoolOf(token) != 0` — otherwise 409
     "the fees do not point at the staking pool yet";
   - writes `launches.cto_at = now()`, `cto_reason`, `fee_mode = 'stakers'`, saves the current metadata to
     `cto_previous_socials`, and replaces the `launch_metadata` description/socials/extra links with the community's.
5. The UI walks the admin through the steps with clear states and explorer links; each step is resumable (a page
   reload reads on-chain state and continues from the first incomplete step).

### Metadata protection
- The CTO keeps the existing `logo_url` (the indexer's `backfillLaunchMetadata` rewrites a row from on-chain data only
  when `logo_url` is missing, so a kept logo means the community's socials are never overwritten by it).
- `/api/save-metadata` lets the on-chain deployer edit their own metadata. Once `cto_at` is set it must **refuse the
  deployer path** (403 "This project was taken over by its community") and accept only the admin path.
- The token page stops showing the deployer the `EditMetadataPanel` once `cto_at` is set, and shows a note that the
  project's info is managed for its community. The original owner cannot modify the token's info by any route.

### One-way guards
- `/api/admin/cto` has no undo. 
- `RewardModePanel` disables "switch to creator" for a project with `cto_at` set, with the note "CTO — fees stay with
  stakers".

### Token page
- `TokenHeader` shows the CTO pill with date and reason.
- Staking appears automatically (`StakingPanel` reads `stakingPoolOf`).
- `CreatorFeePanel`, when the project is CTO, says "Community takeover: fees now go to stakers. Fees accrued before
  {date} remain claimable by the original creator." (on-chain fact: the vault's banked fees stay the creator's).

## Testing
- `npx tsc` clean; a module-load check of every touched route and component file.
- Unit tests (standalone tsx style) for the pure pieces: fee-mode resolution from (target, stakingPool, vault), the
  pill's label/tone mapping, CTO request validation.
- `/api/admin/cto` logic tested with the chain read stubbed (already-CTO refusal, target-mismatch refusal, success
  writes).
- Browser check of `/create` at desktop and phone width (layout, live preview, fee choice, validation states) on the
  local dev server, without launching.
- The real two-transaction CTO flow and the backfill are run once in production by the operator.

## Out of scope
Uniswap V4 / pair tokens / taxes (HoodX V2); clawing back fees a rugger accrued before the CTO; community voting on
CTOs; changing the token's on-chain logo/description (on-chain `TokenInfo` is immutable — the CTO replaces the cached
metadata the site displays).
