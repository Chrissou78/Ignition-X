# Fee modes and community takeover — operations

Every launch's trading fees go either to people who stake the token (Stakers) or to its creator (Creator), set at launch; the site shows this as a fee pill. A community takeover (CTO) is for a rugged or abandoned project: an admin sends its fees to stakers for good and replaces its description and links with the community's.

## First deploy — in this order

The order matters: the frontend and indexer read new columns that the migration adds.

1. In the Supabase SQL editor, optionally verify that `launch_metadata` has a unique constraint
   on `(chain_id, token_address)`:

   ```sql
   select indexname, indexdef from pg_indexes where tablename = 'launch_metadata';
   ```

   Then apply `indexer/migrations/2026-10-02-launch-fee-mode-cto.sql` in full.

2. Pull and rebuild the frontend:

   ```bash
   cd ~/hoodxchange && git pull && cd frontend && npm run build && pm2 restart hoodxchange
   ```

   The PM2 process is `hoodxchange`, never `hoodxchange-frontend`.

3. Confirm which RPC the indexer uses (`RPC_URL_ROBINHOOD` in `indexer/.env`). Some
   providers (Alchemy, for one) report a missing contract getter as a bare "execution
   reverted" with RPC code -32000; the indexer treats that as "function missing", but it is
   worth knowing which provider you are on if a fee-mode lookup ever fails.

4. Restart the indexer process. Find its PM2 name with `pm2 ls` — do not guess:

   ```bash
   pm2 restart <indexer-process-name>
   ```

   If a fee-mode lookup keeps failing on the same block range, the indexer retries three
   times, then logs "fee mode: giving up on blocks X–Y" and moves on rather than stalling the
   chain. Run the backfill (next section) to heal those launches.

## Backfill fee modes

Run a dry-run first to review the summary and any warnings:

```bash
cd indexer && npx tsx scripts/backfill-fee-mode.ts
```

Review the output for "unresolved" or "mismatch" lines. These mean:

- **Unresolved:** the launch's on-chain fee target (what its locked position currently pays)
  matches neither its pool nor its vault. The launch shows no fee pill.
- **Mismatch:** the launch's fee-locker position belongs to another token in an older fee
  locker. The launch shows no fee pill.

Nothing is guessed. Launches with either state must be handled manually. Then apply:

```bash
cd indexer && npx tsx scripts/backfill-fee-mode.ts --apply
```

## Before the first takeover

A takeover replaces a project's public info, so confirm nobody but the server can write to
`launch_metadata`: neither `anon` nor `authenticated` may have UPDATE or DELETE on it. These
are read-only checks, run them in the Supabase SQL editor:

```sql
select grantee, privilege_type from information_schema.role_table_grants where table_name = 'launch_metadata';
select * from pg_policies where tablename = 'launch_metadata';
```

If `anon` or `authenticated` shows UPDATE or DELETE (as a grant or a permissive policy), fix
that before running a takeover.

## Running a community takeover

Navigate to `/admin`, select the project, and click "Community takeover (CTO)".

1. **Write the public reason** (10–280 characters) — shown on cards and the token page.

2. **Set the community's description and links** — prefilled from the current ones; edit
   as needed.

3. **Complete the three steps in order with the LaunchFactory owner wallet:**

   - **Deploy staking pool** — skipped if one already exists.
   - **Point the fees at it** — routes all new fees to the pool.
   - **Record the takeover** — signs one message to finalize.

If the panel says "the position belongs to a different token," stop and handle it manually:
switching would redirect another project's fees. A CTO cannot be undone.

A reload resumes from the first incomplete step. Fees already collected into the creator's
vault before the takeover remain claimable by the creator; uncollected fees go to stakers.

## What changes publicly

After a successful CTO:

- The gold CTO pill (with date and reason) appears stacked under the logo on project cards
  and under the crown on the King of the Hood card, and in the token header.
- Staking shows on the token page.
- The creator panel explains the takeover.
- The token page displays the community's description and links.
- The original deployer can no longer edit the project's metadata.

## The AI launch wizard is gone

The launch page (`/launch` and `launch.ignition-x.com`, or `launch.hoodxchange.com` before the rename) no longer exists:

- Remove the `launch` subdomain's DNS record if present.
- Remove any reverse-proxy entry for it.
- Disable the Stripe webhook endpoint (`…/api/launch-ai/stripe-webhook`) in the Stripe dashboard.
- Remove the now-unused environment variables from the server's frontend env. Check each with grep first:

  ```bash
  grep -r ANTHROPIC_API_KEY frontend/ indexer/
  grep -r STRIPE_ frontend/ indexer/
  grep -r LAUNCH_PRICE_ frontend/ indexer/
  ```

  Then remove them from `frontend/.env.local` or the deployment env.

- The `project_drafts` table was left in place; no cleanup needed.
