# Create Page, Fee-Mode Pill and CTO Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the unused AI launch wizard, redesign `/[chain]/create` as a two-column form with a live preview, show every project's fee mode (Stakers / Creator / CTO) next to DexPaid, and let an admin run a one-way community takeover (CTO) that sends a rugged project's fees to stakers and replaces its socials.

**Architecture:** No contract changes. `fee_mode`, `cto_at` and `cto_reason` become public columns on `launches`, filled by the indexer from two LaunchFactory events (with a backfill script), and the replaced metadata goes to a private `launch_cto_history` table through one atomic SQL function. The admin CTO flow uses the factory's existing `deployRewardTargetFor` and `setPositionRewardTarget`, then records the takeover through a per-action-signed API that verifies on-chain state first. The create page keeps its state and transaction logic in the page file and moves presentation into focused components under `frontend/components/create/`.

**Tech Stack:** Next.js 15 app router (TypeScript, Tailwind), wagmi/viem, Supabase (Postgres + PostgREST), the indexer in `indexer/` (tsx), PGlite for SQL tests.

**Spec:** `docs/superpowers/specs/2026-10-02-create-page-fee-modes-cto-design.md`

## Global Constraints

- **No contract changes.** CTO uses LaunchFactory `deployRewardTargetFor(token, pool, positionId, false, 0x0)` and `setPositionRewardTarget(positionId, newTarget)` (both `onlyOwner`; ABI already in `frontend/config/abis.ts` `launchFactoryAbi`).
- Fee modes: `'stakers' | 'creator'`; display labels **Stakers** (green), **Creator** (silver). The **CTO** tag (award-gold) is a separate tag, shown in addition to the fee mode (after a CTO the mode reads Stakers). No fee-mode pill when `fee_mode` is null; no CTO tag when `cto_at` is null.
- Card layout (user-specified): on the main-page project cards, the logo column holds the logo and, stacked one under another beneath it, **Dex Paid**, the **fee mode**, then the **CTO** tag. The live/ongoing badge stays top-right. On the King of the Hood card the same three stack vertically under the **KotH crown** (top-right). On both, Dex Paid moves out of the stats row into the stack.
- Tooltips (exact): Stakers — "Trading fees pay holders who stake this token."; Creator — "Trading fees go to the creator's wallet."; CTO tag — "Community takeover on {date}: {reason}. Fees now go to stakers."
- CTO is **one-way**: nothing may unset `cto_at`; `RewardModePanel` must not switch a CTO project to creator fees.
- CTO reason: required, **10–280 characters**, public.
- `cto_previous_socials` is **never public**: it lives in `launch_cto_history` (service role only), not on `launches`.
- The CTO keeps the existing `logo_url`.
- After a CTO, the original owner can no longer modify the token's info: `/api/save-metadata` refuses the on-chain deployer path with 403 "This project was taken over by its community" (the admin path still works), and the token page no longer shows them the edit panel.
- The create page keeps every existing field and the exact same `createToken(name, symbol, firstBuyWei, 0n, info, creatorFees)` transaction; default fee mode is Stakers.
- The `project_drafts` table is **not** dropped.
- Tests follow the repo's standalone style (`check(name, cond)`, exit 1 on failure), run with `npx tsx <file>`.
- Never stage the unrelated working-tree changes (types/ethers-contracts, scripts/*, frontend/tsconfig.tsbuildinfo, docs/superpowers/specs/2026-09-18-perp-platform-design.md). Commit on main; do not push (the controller pushes at the end).
- Code comments in the repo's voice: explain *why*, full sentences.

## File Map

- Delete (Task 1): `frontend/app/[chain]/launch/page.tsx`, `frontend/app/[chain]/launch/[slug]/page.tsx`, `frontend/app/api/launch-ai/**`, `frontend/components/ProjectWebsitePreview.tsx`, `frontend/lib/aiText.ts`, `frontend/lib/launchPricing.ts`, `frontend/lib/projectDrafts.ts`
- Modify (Task 1): `frontend/components/Nav.tsx`, `frontend/lib/routes.ts`, `frontend/middleware.ts`
- Create (Task 2): `indexer/migrations/2026-10-02-launch-fee-mode-cto.sql`, `indexer/src/launchCto.sql.test.ts`
- Create (Task 3): `indexer/src/feeMode.ts`, `indexer/src/feeMode.test.ts`, `indexer/scripts/backfill-fee-mode.ts`; Modify: `indexer/src/abis/events.ts`, `indexer/src/indexer.ts`, `indexer/package.json`
- Create (Task 4): `frontend/lib/feeModePill.ts`, `frontend/lib/feeModePill.test.mts`, `frontend/components/FeeModePill.tsx`; Modify: `frontend/lib/api.ts`, `frontend/components/TokenCard.tsx`, `frontend/components/KingOfTheHood.tsx`, `frontend/components/token/TokenHeader.tsx`, `frontend/app/[chain]/token/[address]/page.tsx`
- Create (Task 5): `frontend/lib/cto.ts`, `frontend/lib/cto.test.mts`, `frontend/app/api/admin/cto/route.ts`; Modify: `frontend/lib/adminAuth.ts`, `frontend/app/api/save-metadata/route.ts`
- Create (Task 6): `frontend/components/admin/CtoPanel.tsx`; Modify: `frontend/app/admin/page.tsx`, `frontend/app/api/admin/projects/route.ts`, `frontend/components/admin/RewardModePanel.tsx`, `frontend/components/stake/CreatorFeePanel.tsx`
- Create (Task 7): `frontend/components/create/{FormSection,MainSocialFields,ExtraSocialsEditor,FeeModeChoice,TokenPreviewCard,LaunchSummary}.tsx`; Modify: `frontend/app/[chain]/create/page.tsx`
- Create (Task 8): `docs/fee-modes-and-cto.md`

---

### Task 1: Remove the AI launch wizard

**Files:** the Task 1 entries in the File Map.

**Interfaces:**
- Produces: no `launch` feature anywhere — `CHAIN_FEATURES` in `frontend/lib/routes.ts` no longer contains `"launch"`, `launchProjectHref` is gone, `middleware.ts` has no `launch` subdomain entry, the Nav has no "Launch" link.

- [ ] **Step 1: Confirm each file is wizard-only**

Run from `frontend/`:
```bash
for f in components/ProjectWebsitePreview lib/aiText lib/launchPricing lib/projectDrafts; do echo "== $f"; grep -rln "$(basename $f)" app components lib hooks middleware.ts | grep -v "^$f"; done
grep -rn "launchProjectHref\|/launch\b\|\"/launch\|launch-ai" app components lib hooks middleware.ts
```
Expected: every importer/reference is inside `app/[chain]/launch/**`, `app/api/launch-ai/**`, the four files themselves, `lib/routes.ts`, `middleware.ts`, `components/Nav.tsx`, or a comment. If anything ELSE imports one of them (for example `lib/launchPricing.ts` used by an unrelated page), keep that file, remove only the wizard-specific parts, and note it in the report.

- [ ] **Step 2: Delete the wizard**

```bash
git rm -r "app/[chain]/launch" app/api/launch-ai components/ProjectWebsitePreview.tsx lib/aiText.ts lib/launchPricing.ts lib/projectDrafts.ts
```

- [ ] **Step 3: Remove the links and the subdomain**

- `components/Nav.tsx`: delete the entry `{ feature: "launch", label: "Launch" },` (line ~94).
- `lib/routes.ts`: remove `"launch"` from `CHAIN_FEATURES`, and delete `launchProjectHref` with its comment block.
- `middleware.ts`: delete the `launch: "launch",` entry (line ~14).
- Any comment that references `app/[chain]/launch/page.tsx` as a pattern to copy (e.g. `components/AdminGate.tsx` line ~10) — reword it to reference `app/admin/page.tsx` instead.
- If `frontend/.env.example` exists and lists variables used only by the deleted files (Stripe keys, AI keys only `lib/aiText.ts` read), remove those lines. Check each with `grep -rn VAR app lib components` first.

- [ ] **Step 4: Verify**

```bash
cd frontend && npx tsc --noEmit --incremental false -p . && grep -rn "launch-ai\|launchProjectHref\|ProjectWebsitePreview\|projectDrafts\|aiText\|launchPricing" app components lib hooks middleware.ts
```
Expected: tsc exit 0; grep prints nothing.

- [ ] **Step 5: Commit**

```bash
git add -A frontend/app frontend/components frontend/lib frontend/middleware.ts
git status --short | grep -v "types/ethers\|scripts/\|tsbuildinfo\|perp-platform"   # review: only wizard deletions + the three edits
git commit -m "Remove the AI launch wizard: never used (7 test drafts, no launches, no payments)"
```
(If `git add -A frontend/...` picks up `frontend/tsconfig.tsbuildinfo`, unstage it with `git restore --staged frontend/tsconfig.tsbuildinfo`.)

---

### Task 2: Database — fee mode and CTO columns, the CTO history, the atomic record function

**Files:**
- Create: `indexer/migrations/2026-10-02-launch-fee-mode-cto.sql`
- Create: `indexer/src/launchCto.sql.test.ts`
- Modify: `indexer/package.json` (add the test to `test:probets`'s neighbour — a new script `test:launch` and append it to `test:probets` is NOT wanted; add `"test:launch": "tsx src/launchCto.sql.test.ts && tsx src/feeMode.test.ts"` — Task 3 creates feeMode.test.ts, so for now set it to `tsx src/launchCto.sql.test.ts`)

**Interfaces:**
- Produces (database):
  - `launches.fee_mode text` (`'stakers' | 'creator' | null`), `launches.cto_at timestamptz`, `launches.cto_reason text`
  - table `launch_cto_history (id, chain_id, token_address, reason, admin_wallet, previous_metadata jsonb, created_at)` — service role only
  - `record_launch_cto(p_chain_id int, p_token_address text, p_reason text, p_admin_wallet text, p_metadata jsonb) returns timestamptz` — raises `cto: …` messages; `p_metadata` keys: `description, website_url, twitter_url, telegram_url, discord_url, extra_socials`

- [ ] **Step 1: Write the migration**

Create `indexer/migrations/2026-10-02-launch-fee-mode-cto.sql`:

```sql
-- Fee modes and community takeovers (CTO).
--
-- See docs/superpowers/specs/2026-10-02-create-page-fee-modes-cto-design.md.
-- fee_mode says where a launch's LP fees go now; the indexer keeps it current
-- from LaunchFactory's LaunchRewardMode and PositionRewardTargetChanged
-- events. cto_at / cto_reason are public: the card and token page show them.
-- What a takeover replaced is kept in launch_cto_history, which only the
-- service role can read — the rugger's old links are a record, not content.

alter table public.launches
  add column if not exists fee_mode text check (fee_mode in ('stakers', 'creator')),
  add column if not exists cto_at timestamptz,
  add column if not exists cto_reason text;

create table if not exists public.launch_cto_history (
  id bigint generated always as identity primary key,
  chain_id int not null,
  token_address text not null,
  reason text not null,
  admin_wallet text not null,
  previous_metadata jsonb,
  created_at timestamptz not null default now()
);
alter table public.launch_cto_history disable row level security;
revoke all on public.launch_cto_history from anon, authenticated;
grant all on public.launch_cto_history to service_role;

-- Record a takeover in one transaction: mark the launch, keep what is being
-- replaced, and put the community's metadata in place. One-way by
-- construction — a launch that already has cto_at is refused, and nothing
-- here or anywhere else clears it. The logo is deliberately left alone: the
-- indexer's metadata self-heal only rewrites rows with no logo, so keeping it
-- is what keeps the community's links from being overwritten.
create or replace function public.record_launch_cto(
  p_chain_id int,
  p_token_address text,
  p_reason text,
  p_admin_wallet text,
  p_metadata jsonb
) returns timestamptz
language plpgsql
as $$
declare
  v_launch public.launches%rowtype;
  v_previous jsonb;
  v_now timestamptz := now();
begin
  if p_reason is null or length(btrim(p_reason)) < 10 or length(btrim(p_reason)) > 280 then
    raise exception 'cto: the reason must be 10 to 280 characters';
  end if;

  select * into v_launch
    from public.launches
   where chain_id = p_chain_id and lower(token_address) = lower(p_token_address)
     for update;
  if not found then
    raise exception 'cto: launch % not found', p_token_address;
  end if;
  if v_launch.cto_at is not null then
    raise exception 'cto: this project was already taken over on %', v_launch.cto_at;
  end if;

  select to_jsonb(m) - 'id' into v_previous
    from public.launch_metadata m
   where m.chain_id = p_chain_id and lower(m.token_address) = lower(p_token_address);

  insert into public.launch_cto_history (chain_id, token_address, reason, admin_wallet, previous_metadata)
  values (p_chain_id, v_launch.token_address, btrim(p_reason), p_admin_wallet, v_previous);

  update public.launches
     set cto_at = v_now, cto_reason = btrim(p_reason), fee_mode = 'stakers'
   where id = v_launch.id;

  insert into public.launch_metadata (
    chain_id, token_address, description, website_url, twitter_url, telegram_url, discord_url, extra_socials
  ) values (
    p_chain_id, v_launch.token_address,
    nullif(p_metadata->>'description', ''),
    nullif(p_metadata->>'website_url', ''),
    nullif(p_metadata->>'twitter_url', ''),
    nullif(p_metadata->>'telegram_url', ''),
    nullif(p_metadata->>'discord_url', ''),
    coalesce(p_metadata->'extra_socials', '[]'::jsonb)
  )
  on conflict (chain_id, token_address) do update set
    description = excluded.description,
    website_url = excluded.website_url,
    twitter_url = excluded.twitter_url,
    telegram_url = excluded.telegram_url,
    discord_url = excluded.discord_url,
    extra_socials = excluded.extra_socials;

  return v_now;
end;
$$;

revoke all on function public.record_launch_cto(int, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_launch_cto(int, text, text, text, jsonb) to service_role;

notify pgrst, 'reload schema';
```

Before relying on `on conflict (chain_id, token_address)`, confirm `launch_metadata` has that unique constraint: `grep -rn "launch_metadata" indexer/migrations | grep -i "unique\|primary"` and the upsert in `frontend/app/api/save-metadata/route.ts` / `indexer/src/backfillLaunchMetadata.ts` (both use `onConflict: "chain_id,token_address"`, so it exists). Also confirm the migrations do not already define `launches` columns with these names.

- [ ] **Step 2: Write the SQL test (fails first: the migration's function doesn't exist until loaded)**

Create `indexer/src/launchCto.sql.test.ts`. `launches` and `launch_metadata` were created outside these migration files, so the test creates minimal stand-ins with exactly the columns the function touches, then loads the migration:

```ts
// The CTO record function, run in a real Postgres (PGlite). launches and
// launch_metadata predate the migrations folder, so minimal stand-ins with
// the columns record_launch_cto touches are created first.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
async function raises(db: PGlite, sql: string, params: unknown[], pattern: RegExp): Promise<boolean> {
  try { await db.query(sql, params); return false; } catch (e: any) { return pattern.test(String(e?.message)); }
}

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(join(here, "..", "migrations", "2026-10-02-launch-fee-mode-cto.sql"), "utf8");

const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create table public.launches (id serial primary key, chain_id int not null, token_address text not null);
  create table public.launch_metadata (
    id serial primary key, chain_id int not null, token_address text not null,
    description text, logo_url text, website_url text, twitter_url text, telegram_url text,
    discord_url text, extra_socials jsonb, dex_paid boolean,
    unique (chain_id, token_address)
  );
  insert into public.launches (chain_id, token_address) values (1, '0xAbC0000000000000000000000000000000000001');
  insert into public.launch_metadata (chain_id, token_address, description, logo_url, twitter_url, extra_socials)
  values (1, '0xAbC0000000000000000000000000000000000001', 'rug', 'https://logo', 'x.com/rugger', '[{"platform":"tiktok","url":"t"}]');
`);
await db.exec(migration);

const TOKEN = "0xabc0000000000000000000000000000000000001"; // lowercase on purpose: matching is case-insensitive
const meta = { description: "Community-run now", website_url: "https://community.xyz", twitter_url: "x.com/community", telegram_url: "", discord_url: "", extra_socials: [{ platform: "github", url: "https://github.com/c" }] };
const call = `select public.record_launch_cto($1, $2, $3, $4, $5::jsonb) as at`;

console.log("Validation");
check("a short reason is refused", await raises(db, call, [1, TOKEN, "too short", "0xadmin", JSON.stringify(meta)], /cto: the reason must be 10 to 280/));
check("a too-long reason is refused", await raises(db, call, [1, TOKEN, "x".repeat(281), "0xadmin", JSON.stringify(meta)], /cto: the reason must be 10 to 280/));
check("an unknown launch is refused", await raises(db, call, [1, "0x0000000000000000000000000000000000000009", "dev sold everything on day two", "0xadmin", JSON.stringify(meta)], /cto: launch .* not found/));

console.log("\nRecording a takeover");
const r = await db.query<{ at: string }>(call, [1, TOKEN, "  dev sold everything on day two  ", "0xadmin", JSON.stringify(meta)]);
check("returns the takeover time", Boolean(r.rows[0]?.at));
const l = (await db.query<any>(`select cto_at, cto_reason, fee_mode from public.launches where id = 1`)).rows[0];
check("cto_at set", Boolean(l.cto_at));
check("reason trimmed", l.cto_reason === "dev sold everything on day two", l.cto_reason);
check("fee_mode is stakers", l.fee_mode === "stakers");
const m = (await db.query<any>(`select * from public.launch_metadata where chain_id = 1`)).rows[0];
check("description replaced", m.description === "Community-run now");
check("twitter replaced", m.twitter_url === "x.com/community");
check("empty telegram stored as null", m.telegram_url === null);
check("extra links replaced", JSON.stringify(m.extra_socials) === JSON.stringify(meta.extra_socials), JSON.stringify(m.extra_socials));
check("logo kept", m.logo_url === "https://logo");
check("dex_paid untouched", m.dex_paid === null);
const h = (await db.query<any>(`select * from public.launch_cto_history`)).rows;
check("one history row", h.length === 1);
check("history keeps the old twitter", h[0]?.previous_metadata?.twitter_url === "x.com/rugger");
check("history keeps the old extra links", JSON.stringify(h[0]?.previous_metadata?.extra_socials) === JSON.stringify([{ platform: "tiktok", url: "t" }]));
check("history records the admin", h[0]?.admin_wallet === "0xadmin");

console.log("\nOne-way");
check("a second takeover is refused", await raises(db, call, [1, TOKEN, "trying to take it over again", "0xadmin", JSON.stringify(meta)], /cto: this project was already taken over/));
check("still one history row", (await db.query<any>(`select count(*)::int n from public.launch_cto_history`)).rows[0].n === 1);

console.log("\nPrivacy");
const priv = (await db.query<any>(`select has_table_privilege('anon', 'public.launch_cto_history', 'select') as s, has_function_privilege('anon', 'public.record_launch_cto(int, text, text, text, jsonb)', 'execute') as e`)).rows[0];
check("anon cannot read the history", priv.s === false);
check("anon cannot record a takeover", priv.e === false);

console.log("\nA launch with no metadata row yet");
await db.exec(`insert into public.launches (chain_id, token_address) values (1, '0xAbC0000000000000000000000000000000000002')`);
await db.query(call, [1, "0xabc0000000000000000000000000000000000002", "abandoned by the deployer", "0xadmin", JSON.stringify(meta)]);
const m2 = (await db.query<any>(`select * from public.launch_metadata where lower(token_address) = '0xabc0000000000000000000000000000000000002'`)).rows;
check("metadata row created", m2.length === 1 && m2[0].description === "Community-run now");
check("history previous_metadata is null", (await db.query<any>(`select previous_metadata from public.launch_cto_history order by id desc limit 1`)).rows[0].previous_metadata === null);

console.log(failures === 0 ? "\nAll launch CTO SQL checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
```

- [ ] **Step 3: Run it**

Run: `cd indexer && npx tsx src/launchCto.sql.test.ts`
Expected: all `ok`, "All launch CTO SQL checks passed." If PGlite rejects `create role`, wrap each in a `do $$ begin create role …; exception when duplicate_object then null; end $$;` block. If a check fails because the function is wrong, fix the migration, not the test.

- [ ] **Step 4: Add the script and commit**

In `indexer/package.json` add `"test:launch": "tsx src/launchCto.sql.test.ts"` to `scripts`.

```bash
git add indexer/migrations/2026-10-02-launch-fee-mode-cto.sql indexer/src/launchCto.sql.test.ts indexer/package.json
git commit -m "Launches: fee_mode and CTO columns, a private CTO history, and one atomic function to record a takeover"
```

---

### Task 3: The indexer keeps `fee_mode` current; backfill existing launches

**Files:**
- Create: `indexer/src/feeMode.ts`, `indexer/src/feeMode.test.ts`, `indexer/scripts/backfill-fee-mode.ts`
- Modify: `indexer/src/abis/events.ts`, `indexer/src/indexer.ts`, `indexer/package.json`

**Interfaces:**
- Consumes: `launches.fee_mode` (Task 2).
- Produces:
  - `feeModeFor(target: string, stakingPool: string, vault: string): "stakers" | "creator" | null` (pure)
  - `resolveFeeMode(client: PublicClient, factory: \`0x${string}\`, feeLocker: \`0x${string}\`, positionId: bigint): Promise<{ token: \`0x${string}\`; mode: "stakers" | "creator" | null; target: string }>`

- [ ] **Step 1: Write the failing test**

Create `indexer/src/feeMode.test.ts`:

```ts
import { feeModeFor } from "./feeMode.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const ZERO = "0x0000000000000000000000000000000000000000";
const POOL = "0x1111111111111111111111111111111111111111";
const VAULT = "0x2222222222222222222222222222222222222222";

check("target = staking pool → stakers", feeModeFor(POOL, POOL, VAULT) === "stakers");
check("target = vault → creator", feeModeFor(VAULT, POOL, VAULT) === "creator");
check("case-insensitive", feeModeFor(POOL.toUpperCase().replace("0X", "0x"), POOL, ZERO) === "stakers");
check("pool only (pre-creator-mode factory) → stakers", feeModeFor(POOL, POOL, ZERO) === "stakers");
check("unknown target → null, never a guess", feeModeFor("0x3333333333333333333333333333333333333333", POOL, VAULT) === null);
check("zero target → null", feeModeFor(ZERO, POOL, VAULT) === null);
check("zero pool and vault never match a zero target", feeModeFor(ZERO, ZERO, ZERO) === null);

console.log(failures === 0 ? "\nAll fee-mode checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
```

Run: `cd indexer && npx tsx src/feeMode.test.ts` → Expected: FAIL (module not found).

- [ ] **Step 2: Implement `indexer/src/feeMode.ts`**

```ts
// Where a launch's LP fees go right now, read from the chain.
//
// FeeLocker holds each launch's locked position and pays its fees to one
// reward target. LaunchFactory records which contract is the launch's staking
// pool and which is its creator vault; comparing the live target with those
// two says the mode. An address that is neither is reported as null rather
// than guessed — a wrong "Stakers" pill would be a claim about someone's money.
import { getAddress, type PublicClient } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000";

export type FeeMode = "stakers" | "creator";

export function feeModeFor(target: string, stakingPool: string, vault: string): FeeMode | null {
  const t = target.toLowerCase();
  if (t === ZERO) return null;
  if (stakingPool.toLowerCase() !== ZERO && t === stakingPool.toLowerCase()) return "stakers";
  if (vault.toLowerCase() !== ZERO && t === vault.toLowerCase()) return "creator";
  return null;
}

const feeLockerPositionsAbi = [
  {
    type: "function", name: "positions", stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
      { name: "tokenId", type: "uint256" }, { name: "projectToken", type: "address" }, { name: "weth", type: "address" },
      { name: "stakingPool", type: "address" }, { name: "exists", type: "bool" },
      { name: "totalTokenBurned", type: "uint256" }, { name: "burnCount", type: "uint256" },
      { name: "totalTokenClaimedToStaking", type: "uint256" }, { name: "totalWethClaimedToStaking", type: "uint256" },
      { name: "totalWethClaimedToPlatform", type: "uint256" }, { name: "claimCount", type: "uint256" },
    ],
  },
] as const;

const factoryTargetsAbi = [
  { type: "function", name: "stakingPoolOf", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "creatorFeeVaultOf", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "address" }] },
] as const;

export async function resolveFeeMode(
  client: PublicClient,
  factory: `0x${string}`,
  feeLocker: `0x${string}`,
  positionId: bigint
): Promise<{ token: `0x${string}`; mode: FeeMode | null; target: string }> {
  const pos = await client.readContract({ address: feeLocker, abi: feeLockerPositionsAbi, functionName: "positions", args: [positionId] });
  const token = getAddress(pos[1]) as `0x${string}`;
  const target = pos[3];
  const [pool, vault] = await Promise.all([
    client.readContract({ address: factory, abi: factoryTargetsAbi, functionName: "stakingPoolOf", args: [token] }),
    // Factories from before creator mode have no creatorFeeVaultOf; treat a
    // failed read as "no vault", which is true for them.
    client.readContract({ address: factory, abi: factoryTargetsAbi, functionName: "creatorFeeVaultOf", args: [token] }).catch(() => ZERO),
  ]);
  return { token, mode: feeModeFor(target, pool as string, vault as string), target };
}
```

Verify the 11-field `positions` output order against `contracts/FeeLocker.sol`'s `Position` struct (tokenId, projectToken, weth, stakingPool, exists, totalTokenBurned, burnCount, totalTokenClaimedToStaking, totalWethClaimedToStaking, totalWethClaimedToPlatform, claimCount). It must match exactly.

- [ ] **Step 3: Run the test**

Run: `cd indexer && npx tsx src/feeMode.test.ts` → Expected: "All fee-mode checks passed."

- [ ] **Step 4: Listen for the two factory events**

In `indexer/src/abis/events.ts`, add to `factoryEventsAbi` (after `TokenLaunched`), copied from `contracts/LaunchFactory.sol` lines ~91–92:

```ts
  {
    type: "event",
    name: "LaunchRewardMode",
    inputs: [
      { name: "positionId", type: "uint256", indexed: true },
      { name: "token", type: "address", indexed: true },
      { name: "creatorFees", type: "bool", indexed: false },
      { name: "rewardTarget", type: "address", indexed: false },
    ],
  },
  {
    type: "event",
    name: "PositionRewardTargetChanged",
    inputs: [
      { name: "positionId", type: "uint256", indexed: true },
      { name: "newTarget", type: "address", indexed: false },
    ],
  },
```
Verify both signatures character-for-character against `contracts/LaunchFactory.sol` (`grep -n "event LaunchRewardMode\|event PositionRewardTargetChanged" contracts/LaunchFactory.sol`).

In `indexer/src/indexer.ts`, after the `TokenLaunched` loop in section "1. New launches from the factory" and after `feeLockerAddress` is read (section 2 reads it — move nothing; add the new block right after the `feeLockerAddress` read), add:

```ts
  // --- 1b. Fee mode: set at launch, changed by an admin switch or a CTO ---
  // Both events resolve the same way — read the live target and compare it
  // with the launch's pool and vault — so a switch and the original launch
  // can never disagree about what the pill says.
  for (const log of launchLogs) {
    if (log.eventName !== "LaunchRewardMode" && log.eventName !== "PositionRewardTargetChanged") continue;
    const { positionId } = log.args as any;
    try {
      const { token, mode, target } = await resolveFeeMode(client, cfg.factoryAddress, feeLockerAddress, positionId as bigint);
      if (!mode) {
        console.warn(`[${cfg.slug}] fee mode: position ${positionId} pays ${target}, which is neither its pool nor its vault`);
        continue;
      }
      const { error } = await supabase
        .from("launches")
        .update({ fee_mode: mode })
        .eq("chain_id", chainRow.id)
        .eq("token_address", token);
      if (error) console.error(`[${cfg.slug}] fee mode update error for ${token}:`, error);
    } catch (err) {
      console.error(`[${cfg.slug}] fee mode resolve failed for position ${positionId}:`, err);
    }
  }
```
Import `resolveFeeMode` from `./feeMode.js` at the top. Check that `launches.token_address` is stored checksummed (the TokenLaunched upsert uses `getAddress`), which matches `resolveFeeMode`'s `getAddress` token.

- [ ] **Step 5: The backfill script**

Create `indexer/scripts/backfill-fee-mode.ts`. Look at an existing script in `indexer/scripts/` (or `indexer/src/backfill*.ts`) for how they load config (`chains` from `../src/config/chains.js` or similar) and the Supabase client, and follow the same pattern. Behaviour:

```ts
// One-off: set launches.fee_mode for every launch already indexed, from the
// chain. Safe to re-run — it only writes what the chain says, and reports
// (never guesses) any launch whose fee target matches neither its pool nor
// its vault.
//
//   cd indexer && npx tsx scripts/backfill-fee-mode.ts            # dry run, prints what it would write
//   cd indexer && npx tsx scripts/backfill-fee-mode.ts --apply    # writes
```
For each configured chain with a `factoryAddress`: read the chain row id, read `feeLocker()` from the factory (as `indexer.ts` does), select `id, token_address, position_id, fee_mode` from `launches` for that chain (page through with `.range()` in chunks of 1000), call `resolveFeeMode` for each `position_id`, verify the returned `token` equals the row's `token_address` (case-insensitive; if not, report "position/token mismatch" and skip — position ids from older factory generations may not map to this FeeLocker), and if `mode` differs from `fee_mode`, print `token old → new` and (with `--apply`) update. Print a summary: counts of stakers / creator / unresolved / mismatched / unchanged.

Add to `indexer/package.json` scripts: `"backfill:fee-mode": "tsx scripts/backfill-fee-mode.ts"` and change `"test:launch"` to `"tsx src/launchCto.sql.test.ts && tsx src/feeMode.test.ts"`.

- [ ] **Step 6: Verify**

Run: `cd indexer && npx tsc --noEmit -p . && npm run test:launch`
Expected: tsc clean (if the indexer has a tsconfig; otherwise `npx tsx --check` isn't available — then run `npx tsx -e "import('./src/indexer.ts').then(()=>console.log('loads'))"` is NOT safe because indexer.ts starts the loop; instead import `./src/feeMode.ts` and `./src/abis/events.ts` only). Both test files pass.

Do NOT run the backfill against production in this task.

- [ ] **Step 7: Commit**

```bash
git add indexer/src/feeMode.ts indexer/src/feeMode.test.ts indexer/scripts/backfill-fee-mode.ts indexer/src/abis/events.ts indexer/src/indexer.ts indexer/package.json
git commit -m "Indexer: keep each launch's fee mode current from LaunchRewardMode and PositionRewardTargetChanged; backfill script"
```

---

### Task 4: Fee-mode pill and CTO tag on cards and the token header

**Files:**
- Create: `frontend/lib/feeModePill.ts`, `frontend/lib/feeModePill.test.mts`, `frontend/components/FeeModePill.tsx`
- Modify: `frontend/lib/api.ts`, `frontend/components/TokenCard.tsx`, `frontend/components/KingOfTheHood.tsx`, `frontend/components/token/TokenHeader.tsx`, `frontend/app/[chain]/token/[address]/page.tsx`

**Interfaces:**
- Consumes: `launches.fee_mode`, `cto_at`, `cto_reason` (Task 2) — the list and detail queries already `select("*")` from `launches`, so the columns arrive without query changes.
- Produces:
  - `type FeeMode = "stakers" | "creator"`
  - `feeModePill(feeMode: FeeMode | null | undefined): { label: "Stakers" | "Creator"; tone: "green" | "silver"; title: string } | null`
  - `ctoTag(ctoAt: string | null | undefined, ctoReason: string | null | undefined): { label: "CTO"; title: string } | null`
  - `<FeeModePill feeMode size? />` and `<CtoTag ctoAt ctoReason size? />` from `frontend/components/FeeModePill.tsx`, `size: "sm" | "md"` (`sm` for cards, `md` for the header)
  - `LaunchRow` gains `fee_mode: FeeMode | null; cto_at: string | null; cto_reason: string | null`

- [ ] **Step 1: Failing test**

Create `frontend/lib/feeModePill.test.mts`:

```ts
import { feeModePill, ctoTag } from "./feeModePill.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const s = feeModePill("stakers");
check("stakers label", s?.label === "Stakers" && s.tone === "green");
check("stakers tooltip", s?.title === "Trading fees pay holders who stake this token.", s?.title);
const c = feeModePill("creator");
check("creator label", c?.label === "Creator" && c.tone === "silver");
check("creator tooltip", c?.title === "Trading fees go to the creator's wallet.", c?.title);
check("no mode, no pill", feeModePill(null) === null);
check("undefined mode, no pill", feeModePill(undefined) === null);

const t = ctoTag("2026-10-02T12:00:00Z", "dev sold everything on day two");
check("CTO tag label", t?.label === "CTO");
check("CTO tooltip names the date and reason", Boolean(t?.title.startsWith("Community takeover on ")) && Boolean(t?.title.endsWith(": dev sold everything on day two. Fees now go to stakers.")), t?.title);
check("no takeover, no tag", ctoTag(null, null) === null);
check("undefined takeover, no tag", ctoTag(undefined, undefined) === null);

console.log(failures === 0 ? "\nAll fee-pill checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
```
Run: `cd frontend && npx tsx lib/feeModePill.test.mts` → FAIL (module missing).

- [ ] **Step 2: `frontend/lib/feeModePill.ts`**

```ts
// What the fee-mode pill and the CTO tag say for a launch. They are two
// separate facts and shown separately: where the fees go, and whether the
// community took the project over (after which the fees go to stakers).
export type FeeMode = "stakers" | "creator";

export function feeModePill(
  feeMode: FeeMode | null | undefined
): { label: "Stakers" | "Creator"; tone: "green" | "silver"; title: string } | null {
  if (feeMode === "stakers") return { label: "Stakers", tone: "green", title: "Trading fees pay holders who stake this token." };
  if (feeMode === "creator") return { label: "Creator", tone: "silver", title: "Trading fees go to the creator's wallet." };
  return null;
}

export function ctoTag(ctoAt: string | null | undefined, ctoReason: string | null | undefined): { label: "CTO"; title: string } | null {
  if (!ctoAt) return null;
  const date = new Date(ctoAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return { label: "CTO", title: `Community takeover on ${date}: ${ctoReason ?? ""}. Fees now go to stakers.` };
}
```
Run the test → "All fee-pill checks passed."

- [ ] **Step 3: `frontend/components/FeeModePill.tsx`**

```tsx
// The fee-mode pill and the CTO tag, styled like the Dex Paid badge so the
// three read as one set of facts about the token: on the main-page cards they
// stack under the logo; in the token header they sit side by side.
import { Coins, Users, Flag } from "lucide-react";
import { feeModePill, ctoTag, type FeeMode } from "@/lib/feeModePill";

const TONE = {
  green: "text-green border-green/45 bg-green/[0.08]",
  silver: "text-silver border-silver/45 bg-silver/[0.08]",
  gold: "text-award-gold border-award-gold/50 bg-award-gold/[0.10]",
} as const;

function Tag({ tone, title, size, icon: Icon, label }: { tone: keyof typeof TONE; title: string; size: "sm" | "md"; icon: typeof Coins; label: string }) {
  return size === "sm" ? (
    <span className={`inline-flex items-center justify-center gap-0.5 text-[9.5px] font-bold uppercase tracking-wide border rounded-md px-1 py-[1px] w-full ${TONE[tone]}`} title={title}>
      <Icon size={9} /> {label}
    </span>
  ) : (
    <span className={`inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide border rounded-full px-2.5 py-1 ${TONE[tone]}`} title={title}>
      <Icon size={12} /> {label}
    </span>
  );
}

export function FeeModePill({ feeMode, size = "sm" }: { feeMode: FeeMode | null | undefined; size?: "sm" | "md" }) {
  const pill = feeModePill(feeMode);
  if (!pill) return null;
  return <Tag tone={pill.tone} title={pill.title} size={size} icon={pill.label === "Stakers" ? Users : Coins} label={pill.label} />;
}

export function CtoTag({ ctoAt, ctoReason, size = "sm" }: { ctoAt: string | null | undefined; ctoReason: string | null | undefined; size?: "sm" | "md" }) {
  const tag = ctoTag(ctoAt, ctoReason);
  if (!tag) return null;
  return <Tag tone="gold" title={tag.title} size={size} icon={Flag} label={tag.label} />;
}
```
Check `award-gold`, `silver`, `green` are Tailwind colour names in `frontend/tailwind.config.js` (they are, per the rebrand) so `text-award-gold`, `border-silver/45` etc. generate.

- [ ] **Step 4: Types and wiring**

- `frontend/lib/api.ts` `LaunchRow`: add
  ```ts
  // Where this launch's LP fees go now (indexer-maintained; null until
  // indexed), and its community takeover if it had one — see
  // indexer/migrations/2026-10-02-launch-fee-mode-cto.sql.
  fee_mode: "stakers" | "creator" | null;
  cto_at: string | null;
  cto_reason: string | null;
  ```
- **`frontend/components/TokenCard.tsx` — the stack under the logo (user-specified layout).** The card is a horizontal flex (`<a className="group flex gap-3 …">`) with `<Badge launch={launch} />` (the live/ongoing icons, top-right — leave it exactly as is), then the 70×70 logo `div`, then the content column. Wrap the logo in a left column and stack the tags under it, in this order — Dex Paid, fee mode, CTO:
  ```tsx
      <div className="w-[70px] shrink-0 flex flex-col items-stretch gap-1">
        {/* the existing 70×70 logo div goes here, unchanged */}
        {dexPaid && (
          <span
            className="inline-flex items-center justify-center gap-0.5 text-[9.5px] font-bold uppercase tracking-wide border rounded-md px-1 py-[1px] w-full text-green border-green/45 bg-green/[0.08]"
            title="Enhanced Token Info paid for on Dexscreener"
          >
            <BadgeCheck size={9} /> Dex Paid
          </span>
        )}
        <FeeModePill feeMode={launch.fee_mode} />
        <CtoTag ctoAt={launch.cto_at} ctoReason={launch.cto_reason} />
      </div>
  ```
  (Move the real logo `div` into that slot — the finished file has no placeholder comment.) REMOVE the `dexPaid` span from the stats row (~line 157) and change that row's condition to `(athUsd != null || volumeUsd != null)`. Keep the 70px logo square. Check that `Badge` (top-right) does not overlap the stack.
- **`frontend/components/KingOfTheHood.tsx` — the stack under the KotH crown (user-specified).** The crown label is `<span className="absolute top-3 right-4 inline-flex … text-award-gold" title="King of the Hood"><Crown …/> KotH</span>`. Replace it with a top-right column that keeps the crown label first and stacks the tags vertically under it, same order: `<div className="absolute top-3 right-4 w-[92px] flex flex-col items-stretch gap-1">` containing the existing crown span (keep its classes minus `absolute top-3 right-4`, and right-align it with `justify-end`), then the Dex Paid tag (the same small stacked style as on TokenCard), `<FeeModePill feeMode={launch.fee_mode} />`, `<CtoTag ctoAt={launch.cto_at} ctoReason={launch.cto_reason} />`. REMOVE the `dexPaid` span from its stats row and change that row's condition to `(athUsd != null || volumeUsd != null)`. Make sure the name/description column doesn't run under the stack (add right padding to the content column, e.g. `pr-24`, if they overlap).
- **`frontend/components/token/TokenHeader.tsx`**: add props `feeMode?: "stakers" | "creator" | null; ctoAt?: string | null; ctoReason?: string | null;`. The badge block (~line 221) renders when `dexPaid || moontok?.listed` — include `feeMode || ctoAt` in that condition and render, after the Dex Paid badge in the `flex justify-end gap-1.5` row, `<FeeModePill feeMode={feeMode} size="md" />` then `<CtoTag ctoAt={ctoAt} ctoReason={ctoReason} size="md" />`.
- **`frontend/app/[chain]/token/[address]/page.tsx`** (~line 250): pass `feeMode={token?.fee_mode ?? null} ctoAt={token?.cto_at ?? null} ctoReason={token?.cto_reason ?? null}` to `TokenHeader`.

- [ ] **Step 5: Verify**

Run: `cd frontend && npx tsc --noEmit --incremental false -p . && npx tsx lib/feeModePill.test.mts`
Expected: tsc exit 0; all checks pass.
Then preview the main page in the Browser pane (dev server). `fee_mode` is null locally until the migration and backfill run, so to see the stack temporarily hard-code `feeMode="stakers"` and a `ctoAt` on the cards, take a screenshot at desktop and at mobile width, then REMOVE the hard-coding before committing. Confirm: logo, then Dex Paid / fee mode / CTO stacked under it; live/ongoing icons still top-right; the card height doesn't grow beyond what the content column already needs.

- [ ] **Step 6: Commit**

```bash
git add frontend/lib/feeModePill.ts frontend/lib/feeModePill.test.mts frontend/components/FeeModePill.tsx frontend/lib/api.ts frontend/components/TokenCard.tsx frontend/components/KingOfTheHood.tsx frontend/components/token/TokenHeader.tsx "frontend/app/[chain]/token/[address]/page.tsx"
git commit -m "Cards: Dex Paid, fee mode and CTO stacked under the logo; the same tags in the token header"
```

---

### Task 5: CTO on the server — signed action, on-chain check, the record, and the metadata guard

**Files:**
- Create: `frontend/lib/cto.ts`, `frontend/lib/cto.test.mts`, `frontend/app/api/admin/cto/route.ts`
- Modify: `frontend/lib/adminAuth.ts`, `frontend/app/api/save-metadata/route.ts`

**Interfaces:**
- Consumes: `record_launch_cto` (Task 2); `verifyAdminAction`, `AdminAction`, `buildAdminActionPayload` (existing, `frontend/lib/adminAuth.ts`).
- Produces:
  - `AdminAction` gains `{ kind: "cto"; token: string; reason: string }`; its payload lines are `HoodXchange admin action`, `kind:cto`, `token:<lowercase>`, `reason:<reason>`, `timestamp:<ts>`.
  - `interface CtoMetadata { description: string; website_url: string; twitter_url: string; telegram_url: string; discord_url: string; extra_socials: ExtraSocial[] }`
  - `validateCtoRequest(body: unknown): { ok: true; token: \`0x${string}\`; chainId: number; reason: string; metadata: CtoMetadata } | { ok: false; error: string }`
  - `ctoTargetCheck(target: string, stakingPool: string): "ok" | "no_pool" | "not_pointed"` (pure)
  - `POST /api/admin/cto` body `{ wallet, signature, timestamp, chainId, token, reason, metadata }` → `{ ok: true, ctoAt }` | `{ error }`

- [ ] **Step 1: Extend `AdminAction`**

In `frontend/lib/adminAuth.ts`: add `| { kind: "cto"; token: string; reason: string }` to the `AdminAction` union, and in `buildAdminActionPayload` handle it before the eth/tx lines:

```ts
  if (action.kind === "cto") {
    // A takeover moves no ETH and names no transaction here: what the
    // signature has to pin is which project and why, so it cannot be
    // replayed against another launch or with a different public reason.
    return ["HoodXchange admin action", "kind:cto", `token:${action.token.toLowerCase()}`, `reason:${action.reason}`, `timestamp:${timestamp}`].join("\n");
  }
```
(Read the current function first; keep the existing kinds' output byte-identical.)

- [ ] **Step 2: Failing test for the pure helpers**

Create `frontend/lib/cto.test.mts`:

```ts
import { validateCtoRequest, ctoTargetCheck } from "./cto.js";
import { buildAdminActionPayload } from "./adminAuth.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const TOKEN = "0x00000000000000000000000000000000000000Ab";
const base = {
  chainId: 4663, token: TOKEN, reason: "dev sold everything on day two",
  metadata: { description: "community", website_url: "https://c.xyz", twitter_url: "", telegram_url: "", discord_url: "", extra_socials: [{ platform: "github", url: "https://github.com/c" }] },
};

console.log("validateCtoRequest");
{
  const r = validateCtoRequest(base);
  check("a good request passes", r.ok === true);
  if (r.ok) {
    check("reason trimmed and kept", r.reason === "dev sold everything on day two");
    check("token checksummed", r.token === "0x00000000000000000000000000000000000000AB" || r.token.toLowerCase() === TOKEN.toLowerCase());
  }
  check("short reason refused", validateCtoRequest({ ...base, reason: "too short" }).ok === false);
  check("long reason refused", validateCtoRequest({ ...base, reason: "x".repeat(281) }).ok === false);
  check("bad token refused", validateCtoRequest({ ...base, token: "0x123" }).ok === false);
  check("missing chain refused", validateCtoRequest({ ...base, chainId: undefined }).ok === false);
  check("non-object body refused", validateCtoRequest(null).ok === false);
  const extras = validateCtoRequest({ ...base, metadata: { ...base.metadata, extra_socials: [{ platform: "github", url: "" }, { platform: "nope", url: "x" }] } });
  check("empty or unknown extra links are dropped", extras.ok === true && extras.metadata.extra_socials.length === 0, JSON.stringify(extras));
  const trimmed = validateCtoRequest({ ...base, metadata: { ...base.metadata, twitter_url: "  x.com/c  " } });
  check("social URLs trimmed", trimmed.ok === true && trimmed.metadata.twitter_url === "x.com/c");
}

console.log("\nctoTargetCheck");
const ZERO = "0x0000000000000000000000000000000000000000";
const POOL = "0x1111111111111111111111111111111111111111";
check("no staking pool yet", ctoTargetCheck(POOL, ZERO) === "no_pool");
check("pool exists but fees not pointed at it", ctoTargetCheck("0x2222222222222222222222222222222222222222", POOL) === "not_pointed");
check("pointed at the pool", ctoTargetCheck(POOL.toUpperCase().replace("0X", "0x"), POOL) === "ok");

console.log("\nSigned payload");
const p = buildAdminActionPayload({ kind: "cto", token: TOKEN, reason: "dev sold everything on day two" }, 123);
check("payload names the token in lowercase and the reason", p === `HoodXchange admin action\nkind:cto\ntoken:${TOKEN.toLowerCase()}\nreason:dev sold everything on day two\ntimestamp:123`, p);

console.log(failures === 0 ? "\nAll CTO checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
```
Run: `cd frontend && npx tsx lib/cto.test.mts` → FAIL (module missing).

- [ ] **Step 3: `frontend/lib/cto.ts`**

```ts
// Request validation and the on-chain precondition for a community
// takeover. Pure, so the rules are tested without a chain or a database.
import { getAddress, isAddress } from "viem";
import { parseExtraSocials, type ExtraSocial } from "@/lib/socialPlatforms";

export interface CtoMetadata {
  description: string;
  website_url: string;
  twitter_url: string;
  telegram_url: string;
  discord_url: string;
  extra_socials: ExtraSocial[];
}

export const CTO_REASON_MIN = 10;
export const CTO_REASON_MAX = 280;

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function validateCtoRequest(
  body: unknown
): { ok: true; token: `0x${string}`; chainId: number; reason: string; metadata: CtoMetadata } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Missing request body" };
  const b = body as Record<string, any>;
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || chainId <= 0) return { ok: false, error: "Missing chain" };
  if (typeof b.token !== "string" || !isAddress(b.token)) return { ok: false, error: "Invalid token address" };
  const reason = str(b.reason, 1000);
  if (reason.length < CTO_REASON_MIN || reason.length > CTO_REASON_MAX) {
    return { ok: false, error: `The reason must be ${CTO_REASON_MIN} to ${CTO_REASON_MAX} characters` };
  }
  const m = (b.metadata ?? {}) as Record<string, unknown>;
  const extra = parseExtraSocials(m.extra_socials).filter((r) => r.url.trim().length > 0);
  return {
    ok: true,
    token: getAddress(b.token) as `0x${string}`,
    chainId,
    reason,
    metadata: {
      description: str(m.description, 2000),
      website_url: str(m.website_url),
      twitter_url: str(m.twitter_url),
      telegram_url: str(m.telegram_url),
      discord_url: str(m.discord_url),
      extra_socials: extra,
    },
  };
}

const ZERO = "0x0000000000000000000000000000000000000000";

/** The takeover is only recorded once the chain agrees: the launch has a
 *  staking pool and its locked position pays that pool. */
export function ctoTargetCheck(target: string, stakingPool: string): "ok" | "no_pool" | "not_pointed" {
  if (stakingPool.toLowerCase() === ZERO) return "no_pool";
  return target.toLowerCase() === stakingPool.toLowerCase() ? "ok" : "not_pointed";
}
```
Check `parseExtraSocials` in `frontend/lib/socialPlatforms.ts`: confirm its signature (it takes the raw JSONB and returns `ExtraSocial[]`, dropping unknown platforms and custom rows without a label). If its behaviour differs (e.g. it keeps empty URLs), the `.filter` above handles empty URLs; adjust the test expectation only if parseExtraSocials legitimately keeps a row the test expects dropped — and say so in the report.

Run the test → "All CTO checks passed."

- [ ] **Step 4: `frontend/app/api/admin/cto/route.ts`**

```ts
// Record a community takeover (CTO). The two on-chain steps — deploying a
// staking pool if the launch has none, and pointing the locked position's
// fees at it — are made by the admin's wallet from the console; this route
// only records the takeover, and only after reading the chain to confirm the
// fees really do go to the staking pool now. One-way: record_launch_cto
// refuses a launch that already has one.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createPublicClient, http } from "viem";
import { verifyAdminAction } from "@/lib/adminAuth";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { launchFactoryAbi, feeLockerAbi } from "@/config/abis";
import { validateCtoRequest, ctoTargetCheck } from "@/lib/cto";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp } = body ?? {};

  const v = validateCtoRequest(body);
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });

  if (!(await verifyAdminAction(wallet, signature, Number(timestamp), { kind: "cto", token: v.token, reason: String(body.reason) }))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const chain = getChainConfigByChainId(v.chainId);
  if (!chain || !chain.factoryAddress) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const { data: chainRow } = await supabaseAdmin.from("chains").select("id").eq("slug", chain.slug).maybeSingle();
  if (!chainRow) return NextResponse.json({ error: "Unknown chain" }, { status: 400 });

  const { data: launch } = await supabaseAdmin
    .from("launches")
    .select("id, position_id, cto_at")
    .eq("chain_id", chainRow.id)
    .ilike("token_address", v.token)
    .maybeSingle();
  if (!launch) return NextResponse.json({ error: "Launch not found" }, { status: 404 });
  if (launch.cto_at) return NextResponse.json({ error: "This project was already taken over." }, { status: 409 });

  // The chain is the authority on where the fees go.
  const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });
  const [stakingPool, feeLocker] = await Promise.all([
    client.readContract({ address: chain.factoryAddress, abi: launchFactoryAbi, functionName: "stakingPoolOf", args: [v.token] }) as Promise<string>,
    client.readContract({ address: chain.factoryAddress, abi: launchFactoryAbi, functionName: "feeLocker" }) as Promise<`0x${string}`>,
  ]);
  const position = (await client.readContract({
    address: feeLocker, abi: feeLockerAbi, functionName: "positions", args: [BigInt(launch.position_id)],
  })) as readonly unknown[];
  const target = String(position[3]);

  const check = ctoTargetCheck(target, stakingPool);
  if (check === "no_pool") return NextResponse.json({ error: "This launch has no staking pool yet — deploy it first." }, { status: 409 });
  if (check === "not_pointed") return NextResponse.json({ error: "The fees do not point at the staking pool yet — switch them first." }, { status: 409 });

  const { data: ctoAt, error } = await supabaseAdmin.rpc("record_launch_cto", {
    p_chain_id: chainRow.id,
    p_token_address: v.token,
    p_reason: v.reason,
    p_admin_wallet: wallet,
    p_metadata: v.metadata,
  });
  if (error) {
    const msg = error.message.replace(/^.*cto: /, "");
    return NextResponse.json({ error: msg }, { status: /already taken over/.test(error.message) ? 409 : 400 });
  }
  return NextResponse.json({ ok: true, ctoAt });
}
```
Before writing, confirm: `launchFactoryAbi` has `feeLocker` and `stakingPoolOf` entries (if `feeLocker` is missing, add `{ type: "function", name: "feeLocker", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }` to it); `feeLockerAbi`'s `positions` output index 3 is `stakingPool` (it is: outputs nftTokenId, projectToken, weth, stakingPool, exists — viem decodes the declared outputs only, which is fine because they are the leading fields); `getChainConfigByChainId`, `toViemChain` exist in `@/config/chains`; `verifyAdminAction(wallet, signature, timestamp, action)` signature in adminAuth.ts. The reason passed to `verifyAdminAction` must be the exact string the admin signed (`String(body.reason)`, not the trimmed one) — the panel signs the trimmed reason and sends it, so both match.

- [ ] **Step 5: Guard `/api/save-metadata`**

In `frontend/app/api/save-metadata/route.ts`, after the launch's chain row is known and before the deployer-signature branch authorises (read the file; the authorisation is around lines ~107–115, with `authorized = await verifyAdmin(...)` for the admin path), add: when the request is NOT the admin path, look up `launches.cto_at` for (chain id, token) — `supabaseAdmin.from("launches").select("cto_at").eq("chain_id", <id>).ilike("token_address", tokenAddress).maybeSingle()` — and if `cto_at` is set return `NextResponse.json({ error: "This project was taken over by its community" }, { status: 403 })`. Comment why: the on-chain deployer of a taken-over project is the person the takeover is protecting holders from. Use the same Supabase admin client the file already uses.

- [ ] **Step 6: Verify**

Run: `cd frontend && npx tsc --noEmit --incremental false -p . && npx tsx lib/cto.test.mts`
Then load-check the route modules with placeholder env (they create a Supabase client at module scope):
```bash
cd frontend && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=x npx tsx --tsconfig ./tsconfig.json -e "await import('./app/api/admin/cto/route.ts'); await import('./app/api/save-metadata/route.ts'); console.log('routes load')"
```
Expected: tsc exit 0; all CTO checks pass; "routes load".

- [ ] **Step 7: Commit**

```bash
git add frontend/lib/cto.ts frontend/lib/cto.test.mts "frontend/app/api/admin/cto/route.ts" frontend/lib/adminAuth.ts frontend/app/api/save-metadata/route.ts frontend/config/abis.ts
git commit -m "CTO API: per-action signed, recorded only when the chain shows fees going to stakers; deployers can't edit a taken-over project"
```
(Only include `frontend/config/abis.ts` if you had to add `feeLocker`.)

---

### Task 6: CTO in the admin console; one-way guards on the panels

**Files:**
- Create: `frontend/components/admin/CtoPanel.tsx`
- Modify: `frontend/app/admin/page.tsx`, `frontend/app/api/admin/projects/route.ts`, `frontend/components/admin/RewardModePanel.tsx`, `frontend/components/stake/CreatorFeePanel.tsx`

**Interfaces:**
- Consumes: `POST /api/admin/cto` and `buildAdminActionPayload({ kind: "cto", token, reason }, ts)` (Task 5); `launchFactoryAbi.deployRewardTargetFor`, `setPositionRewardTarget`, `stakingPoolOf`, `feeLocker`; `feeLockerAbi.positions`; `ExtraSocialsEditor` is NOT available yet (Task 7) — this panel uses simple inputs for the four main socials and a JSON-free list editor of its own (described below).
- Produces: `<CtoPanel chain tokenAddress poolAddress positionId ctoAt onDone />`; `RewardModePanel` accepts `ctoAt?: string | null`.

- [ ] **Step 1: Load `cto_at` / `cto_reason` / `fee_mode` in the admin project list**

In `frontend/app/api/admin/projects/route.ts`, add `fee_mode, cto_at, cto_reason` to the `.select(...)` column list. In `frontend/app/admin/page.tsx`, add those three fields to the `AdminProject` type.

- [ ] **Step 2: `frontend/components/admin/CtoPanel.tsx`**

Build a client component with this behaviour (follow `RewardModePanel.tsx`'s style for reads/writes, `useWriteContract`, `useWaitForTransactionReceipt`, explorer links, and error display):

- Props: `{ chain: ChainUiConfig; tokenAddress: \`0x${string}\`; poolAddress: \`0x${string}\` | undefined; positionId: number | string | undefined; ctoAt: string | null | undefined; onDone: (ctoAt: string) => void }`.
- If `ctoAt` is set: render a read-only gold box "Community takeover recorded on {date}. Fees go to stakers for good." and nothing else.
- Otherwise, on mount fetch the current metadata (`supabase.from("launch_metadata").select("description, website_url, twitter_url, telegram_url, discord_url, extra_socials").eq("token_address", tokenAddress).maybeSingle()` with the public client from `@/lib/supabase`, or the token detail fetcher in `lib/api.ts` if one exists) and prefill the form.
- Form: Reason (textarea, required, live counter `n / 280`, minimum 10), Description (textarea), Website, X, Telegram, Discord (inputs), Extra links (rows of platform `<select>` over `SOCIAL_PLATFORMS` + URL input + remove button, and "+ Add a link"; custom platforms are out of scope here — existing custom rows are kept as they are and listed read-only with a remove button).
- Live on-chain state (read with `useReadContract`, refetched after each tx): `stakingPoolOf(token)`, `feeLocker()`, then FeeLocker `positions(positionId)` → `target`. Derive steps:
  1. **Deploy staking pool** — done when `stakingPoolOf != 0x0`. Button calls `deployRewardTargetFor(token, poolAddress, BigInt(positionId), false, zeroAddress)`.
  2. **Point the fees at it** — done when `target == stakingPoolOf`. Button calls `setPositionRewardTarget(BigInt(positionId), stakingPoolOf)`; disabled until step 1 is done.
  3. **Record the takeover** — enabled when steps 1–2 are done and the reason is 10–280 chars. Signs `buildAdminActionPayload({ kind: "cto", token: tokenAddress, reason: reason.trim() }, ts)` with `useSignMessage`, POSTs `/api/admin/cto` with `{ wallet, signature, timestamp: ts, chainId: chain.chainId, token: tokenAddress, reason: reason.trim(), metadata }`, and on success calls `onDone(ctoAt)`.
- Each step shows ✓ when done (derived from chain state, so a reload resumes at the first incomplete step), its tx hash with an explorer link while pending, and errors.
- Header copy: "Community takeover (CTO)". Under it, one paragraph: "For a rugged or abandoned project. Its trading fees go to stakers for good, and the community's links replace the creator's. This can't be undone. Fees the creator had already accrued stay claimable by them."
- Comment at the top explaining the three steps and why recording happens last (the chain must already agree).

- [ ] **Step 3: Wire it into the admin page**

In `frontend/app/admin/page.tsx`, below the `RewardModePanel` block (~line 275), render `<CtoPanel chain={...} tokenAddress={...} poolAddress={...} positionId={selected.position_id} ctoAt={selected.cto_at} onDone={(ctoAt) => { setSelected({ ...selected, cto_at: ctoAt, fee_mode: "stakers" }); setProjects((prev) => prev.map((p) => (p.id === selected.id ? { ...p, cto_at: ctoAt, fee_mode: "stakers" } : p))); }} />` under the same `selected.chains?.slug && getChainConfig(...)` guard. Pass `ctoAt={selected.cto_at}` to `RewardModePanel` too. In the project list on the left, show a small "CTO" tag next to a project's name when `cto_at` is set.

- [ ] **Step 4: One-way guard in `RewardModePanel`**

Add the optional prop `ctoAt?: string | null`. When it is set and the panel would switch TO creator fees (`!isCreatorMode` → switch target is the vault), disable that button and show "CTO — fees stay with stakers." Switching to the staking pool stays allowed. Comment why.

- [ ] **Step 5: `CreatorFeePanel` note**

`frontend/components/stake/CreatorFeePanel.tsx` needs to know about a CTO. Find where it is rendered (`grep -rn "CreatorFeePanel" frontend/app frontend/components`) and pass `ctoAt` from the token row (`token?.cto_at`). When `ctoAt` is set, show above its existing content: "Community takeover on {date}: fees now go to stakers. Fees accrued before then remain claimable by the original creator." Keep the claim UI (the vault's banked fees are still the creator's on-chain).

- [ ] **Step 5b: The original owner loses the edit panel**

`frontend/app/[chain]/token/[address]/page.tsx` (~line 254) renders `<EditMetadataPanel … deployer={onChainInfo.deployer} …/>` so the on-chain deployer can edit the token's info. When `token?.cto_at` is set, do not render `EditMetadataPanel` at all; render instead a one-line muted note: "Community takeover on {date} — this project's info is managed by HoodXchange for its community." (Admins edit a CTO project's info from `/admin`; `/api/save-metadata` already refuses the deployer after a CTO — Task 5.) Also check `frontend/components/token/EditMetadataPanel.tsx` (or wherever it lives) for any other write it makes besides `/api/save-metadata` (e.g. a direct Supabase write or a banner upload that saves a URL); if there is one, guard it the same way and report it.

- [ ] **Step 5c: After a CTO the token page shows the community's info, not the on-chain creator's**

`frontend/app/[chain]/token/[address]/page.tsx` (~lines 206–220) builds `mergedMetadata` preferring the on-chain `getTokenInfo()` description and socials over `launch_metadata`. After a CTO that would keep showing the rugger's description and links (the on-chain `TokenInfo` is immutable). When `token?.cto_at` is set, use `token.launch_metadata` for description, website, X, Telegram, Discord, banner and extra links, and keep `logo_url` as `token.launch_metadata?.logo_url ?? onChainInfo?.logo` (the CTO keeps the logo). Comment why. Then `grep -rn "getTokenInfo\|onChainInfo\|socials\.\(website\|twitter\|telegram\|discord\)" frontend/app frontend/components` and apply the same precedence anywhere else the on-chain socials/description are DISPLAYED for a token (not where the deployer address is read); list each place in the report.

- [ ] **Step 5d: The indexer's logo self-heal must not overwrite a CTO project**

`indexer/src/backfillLaunchMetadata.ts` rewrites description and socials from on-chain data for any launch whose `launch_metadata.logo_url` is missing. Add `cto_at` to its `launches` select and skip launches with `cto_at` set (comment why: their displayed info is the community's, and the on-chain info is the rugger's). Include this file in the commit.

- [ ] **Step 6: Verify**

Run: `cd frontend && npx tsc --noEmit --incremental false -p .` → exit 0.
Start the dev server with the Browser pane (`.claude/launch.json` — if it has no frontend entry, add `{ "name": "frontend", "runtimeExecutable": "npm", "runtimeArgs": ["run", "dev"], "port": 3000, "cwd": "frontend" }` or match how the repo's launch.json is structured) and open `/admin`. Without an admin wallet the panel won't unlock — that is fine: confirm the page compiles and renders without console errors. Do NOT send any transaction.

- [ ] **Step 7: Commit**

```bash
git add frontend/components/admin/CtoPanel.tsx frontend/app/admin/page.tsx frontend/app/api/admin/projects/route.ts frontend/components/admin/RewardModePanel.tsx frontend/components/stake/CreatorFeePanel.tsx "frontend/app/[chain]/token/[address]/page.tsx" indexer/src/backfillLaunchMetadata.ts
git commit -m "Admin: one-way community takeover (deploy pool, point fees, record); CTO guards on the fee panels; the original owner loses the edit panel"
```
(Also add whichever file renders `CreatorFeePanel` if you changed it.)

---

### Task 7: The create page — two columns with a live preview

**Files:**
- Create: `frontend/components/create/FormSection.tsx`, `MainSocialFields.tsx`, `ExtraSocialsEditor.tsx`, `FeeModeChoice.tsx`, `TokenPreviewCard.tsx`, `LaunchSummary.tsx`
- Modify: `frontend/app/[chain]/create/page.tsx`

**Interfaces:**
- Consumes: `FeeModePill` (Task 4); existing `ImagePicker`, `Panel`, `Button`, `PlatformIcon`, `CustomSocialIcon`, `XIcon`, `TelegramIcon`, `DiscordIcon` (`@/components/icons/BrandIcons`), `Globe` (lucide), `SOCIAL_PLATFORMS`, `CUSTOM_SOCIAL_PLATFORM`, `CUSTOM_SOCIAL_ICON_IDS`, `ExtraSocial`.
- Produces: the redesigned page. **Unchanged:** all state, validation, `handleCreate`, the two `useEffect`s, and the `createToken` call in `page.tsx` lines ~36–252 — only the returned JSX changes.

- [ ] **Step 1: `FormSection.tsx`**

```tsx
// One numbered section of the create form. The number is the order a
// creator fills things in, not decoration — it is what makes a long form
// read as three short ones.
import { Panel } from "@/components/ui/Panel";

export function FormSection({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Panel>
      <div className="flex items-baseline gap-3 mb-4">
        <span className="w-7 h-7 shrink-0 rounded-full border border-silver/50 text-chrome text-sm font-black flex items-center justify-center">{n}</span>
        <div>
          <h2 className="font-display font-black uppercase tracking-wide text-lg leading-none">{title}</h2>
          {hint && <p className="text-xs text-muted mt-1">{hint}</p>}
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </Panel>
  );
}
```
Check `Panel`'s props (`components/ui/Panel.tsx`) accept `children` only or also `className`; adapt if needed.

- [ ] **Step 2: `MainSocialFields.tsx`**

```tsx
// The four socials that live on-chain in TokenInfo.socials, each with its
// platform's icon so the grid scans at a glance.
import { Globe } from "lucide-react";
import { XIcon, TelegramIcon, DiscordIcon } from "@/components/icons/BrandIcons";

const input = "w-full bg-transparent border border-line rounded-lg pl-9 pr-3 py-2 text-sm outline-none focus:border-silver transition-colors disabled:opacity-60";

export interface MainSocials { website: string; twitter: string; telegram: string; discord: string }

export function MainSocialFields({ value, onChange, disabled }: { value: MainSocials; onChange: (patch: Partial<MainSocials>) => void; disabled?: boolean }) {
  const fields: { key: keyof MainSocials; placeholder: string; Icon: (p: { size?: number; className?: string }) => JSX.Element }[] = [
    { key: "website", placeholder: "Website", Icon: Globe as any },
    { key: "twitter", placeholder: "X / Twitter", Icon: XIcon as any },
    { key: "telegram", placeholder: "Telegram", Icon: TelegramIcon as any },
    { key: "discord", placeholder: "Discord", Icon: DiscordIcon as any },
  ];
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {fields.map(({ key, placeholder, Icon }) => (
        <label key={key} className="relative block">
          <Icon size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input className={input} placeholder={placeholder} value={value[key]} onChange={(e) => onChange({ [key]: e.target.value })} disabled={disabled} />
        </label>
      ))}
    </div>
  );
}
```
Check the BrandIcons components' props (`size`, `className`); remove the `as any` casts if their types already match.

- [ ] **Step 3: `ExtraSocialsEditor.tsx`**

Move the existing "More socials" editor JSX from `page.tsx` (lines ~313–397) into this component, unchanged in behaviour, with props `{ rows: ExtraSocial[]; onAdd: () => void; onRemove: (i: number) => void; onUpdate: (i: number, patch: Partial<ExtraSocial>) => void; disabled?: boolean }`. Two visual changes only: show the row's icon (a `PlatformIcon` for known platforms, the chosen `CustomSocialIcon` for custom) at the start of each row, and title the block "More links" with the hint "TikTok, YouTube, GitHub, a whitepaper… or any custom link with its own icon." Keep every class that controls the select's option colours (`[&>option]:bg-panel [&>option]:text-cream`).

- [ ] **Step 4: `FeeModeChoice.tsx`**

Move the "Where the LP trading fees go" block (page.tsx lines ~417–458) into this component with props `{ creatorFees: boolean; onChange: (v: boolean) => void; disabled?: boolean }`. Keep both explanatory paragraphs word for word. Change the card labels to **Stakers** (with the hint "Holders stake your token and earn the fees. You receive nothing from them.") and **Creator** (hint "The fees accrue to you and you claim them yourself. No staking for holders."), and put a `<FeeModePill feeMode={creatorFees ? "creator" : "stakers"} />` in each card's corner. Stakers stays the default (the page's `useState(false)`).

- [ ] **Step 5: `TokenPreviewCard.tsx`**

```tsx
// What the token will look like once it exists — banner, logo, name,
// ticker, its links and fee pill — so a creator sees the result before
// paying for it. Images are previewed from the picked files locally; nothing
// is uploaded until Launch.
import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { XIcon, TelegramIcon, DiscordIcon } from "@/components/icons/BrandIcons";
import { PlatformIcon } from "@/components/icons/PlatformIcons";
import { CustomSocialIcon } from "@/components/icons/CustomSocialIcons";
import { CUSTOM_SOCIAL_PLATFORM, type ExtraSocial } from "@/lib/socialPlatforms";
import { FeeModePill } from "@/components/FeeModePill";
import type { MainSocials } from "@/components/create/MainSocialFields";

function useObjectUrl(file: File | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setUrl(null); return; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url;
}

export function TokenPreviewCard({
  name, symbol, description, logoFile, bannerFile, socials, extraSocials, creatorFees,
}: {
  name: string; symbol: string; description: string; logoFile: File | null; bannerFile: File | null;
  socials: MainSocials; extraSocials: ExtraSocial[]; creatorFees: boolean;
}) {
  const logo = useObjectUrl(logoFile);
  const banner = useObjectUrl(bannerFile);
  const links = [
    socials.website && { key: "w", Icon: Globe },
    socials.twitter && { key: "x", Icon: XIcon },
    socials.telegram && { key: "t", Icon: TelegramIcon },
    socials.discord && { key: "d", Icon: DiscordIcon },
  ].filter(Boolean) as { key: string; Icon: any }[];
  const extras = extraSocials.filter((r) => r.url.trim());

  return (
    <div className="rounded-panel border border-line overflow-hidden bg-panel/80">
      <div className="h-24 bg-grad-metal relative">
        {banner && <img src={banner} alt="" className="absolute inset-0 w-full h-full object-cover" />}
      </div>
      <div className="px-4 pb-4 -mt-8">
        <div className="w-16 h-16 rounded-full border-2 border-bg bg-panel-2 overflow-hidden flex items-center justify-center text-muted text-xs">
          {logo ? <img src={logo} alt="" className="w-full h-full object-cover" /> : "Logo"}
        </div>
        <div className="mt-2 flex items-center gap-2 flex-wrap">
          <div className="font-display font-black text-lg leading-tight truncate">{name.trim() || "Your token"}</div>
          <FeeModePill feeMode={creatorFees ? "creator" : "stakers"} />
        </div>
        <div className="text-xs font-mono text-muted">${(symbol.trim() || "TICKER").toUpperCase()}</div>
        {description.trim() && <p className="text-xs text-muted mt-2 line-clamp-3">{description.trim()}</p>}
        {(links.length > 0 || extras.length > 0) && (
          <div className="mt-3 flex items-center gap-2 flex-wrap text-muted">
            {links.map(({ key, Icon }) => <Icon key={key} size={14} />)}
            {extras.map((r, i) =>
              r.platform === CUSTOM_SOCIAL_PLATFORM
                ? <CustomSocialIcon key={`e${i}`} id={r.icon ?? ""} size={14} />
                : <PlatformIcon key={`e${i}`} platform={r.platform} size={14} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
```
Check `bg-grad-metal`, `rounded-panel`, `bg-panel-2`, `border-bg` exist in `tailwind.config.js` (the rebrand defined `grad-metal`, `panel`, `panel-2`, `bg`; check `rounded-panel` — `Panel.tsx` uses it if it exists; otherwise use `rounded-2xl`). Use `next/image` only if the repo's lint forbids `<img>` — object URLs work with a plain `<img>`, and `next/image` needs `unoptimized` for blob URLs.

- [ ] **Step 6: `LaunchSummary.tsx`**

Move the summary rows block (page.tsx lines ~460–470) into this component with props `{ creatorFees, launchFee, firstBuyWei, predictedTokensOut, totalRequired, minWalletBalance, balance, currency }` (bigints for wei values, `balance: bigint | undefined`). Rows, in order: Paired with **ETH** · Trade fee **1%** · Liquidity **Locked forever** · Fees **To stakers / To creator** · Launch fee · First buy · Tokens received (only when > 0, green) · **Total required** (gold-lite, bold) · Min wallet balance · Your balance. Keep `formatEther` and `formatNumber` as the page uses them.

- [ ] **Step 7: Recompose `page.tsx`**

Keep everything from the top of the file through `if (!chainConfig) return null;` exactly as it is. Replace the returned JSX with:

```tsx
  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-6xl mx-auto px-4 pt-28 pb-16">
        <div className="text-center mb-8">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Gas-only · fair launch · LP locked</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Launch a token</h1>
          <p className="text-muted text-sm mt-2">
            Deploys your token, seeds Uniswap V3 liquidity, and locks it permanently — all in one transaction.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] gap-6 items-start">
          <div className="space-y-6 min-w-0">
            <FormSection n={1} title="Identity" hint="What your token is called and what it's about.">
              {/* logo picker, name, ticker, description — the existing JSX from the old page, unchanged */}
            </FormSection>
            <FormSection n={2} title="Look & socials" hint="The banner on your token page and where people find you.">
              {/* banner picker */}
              <MainSocialFields value={{ website, twitter, telegram, discord }} onChange={(p) => { if (p.website !== undefined) setWebsite(p.website); if (p.twitter !== undefined) setTwitter(p.twitter); if (p.telegram !== undefined) setTelegram(p.telegram); if (p.discord !== undefined) setDiscord(p.discord); }} disabled={Boolean(submittedHash)} />
              <ExtraSocialsEditor rows={extraSocials} onAdd={addExtraSocial} onRemove={removeExtraSocial} onUpdate={updateExtraSocial} disabled={Boolean(submittedHash)} />
            </FormSection>
            <FormSection n={3} title="Launch" hint="Optional first buy, and where trading fees go — fixed at launch.">
              {/* first buy input + estimate — the existing JSX, unchanged */}
              <FeeModeChoice creatorFees={creatorFees} onChange={setCreatorFees} disabled={Boolean(submittedHash)} />
            </FormSection>
          </div>

          <aside className="space-y-4 lg:sticky lg:top-28">
            <TokenPreviewCard name={name} symbol={symbol} description={description} logoFile={logoFile} bannerFile={bannerFile} socials={{ website, twitter, telegram, discord }} extraSocials={extraSocials} creatorFees={creatorFees} />
            <Panel>
              <div className="space-y-3">
                <LaunchSummary /* props from the page's values */ />
                {/* the existing error lines, the Launch button and the post-submit status block — unchanged */}
              </div>
            </Panel>
          </aside>
        </div>
      </main>
    </PageChrome>
  );
```
Replace each `{/* … the existing JSX … */}` comment with the actual JSX moved from the old return (logo `ImagePicker`, name/ticker/description inputs; banner `ImagePicker`; first-buy input and estimate; error lines; Launch `Button`; post-submit status block) — copied verbatim, not rewritten. Delete the moved blocks from their old place. The finished file must contain no placeholder comments.

- [ ] **Step 8: Verify in the browser**

```bash
cd frontend && npx tsc --noEmit --incremental false -p .
```
Then preview with the Browser pane (`preview_start` the frontend dev server; open `/robinhood/create` or whichever chain slug `config/chains.ts` uses for 4663 — check `slug`). Check at desktop width and with `resize_window` preset `mobile`:
- two columns on desktop, stacked on mobile (form, then the card);
- typing a name/ticker/description updates the preview; picking a logo/banner shows it in the preview; filling X/Telegram shows their icons; adding an extra link shows its icon;
- switching Stakers/Creator updates both pills and the "Fees" summary row;
- entering a first buy shows the token estimate in the section and the summary;
- no console errors (`read_console_messages`).
Do NOT connect a wallet or click Launch. Take one desktop and one mobile screenshot for the report. Reset the viewport (`preset: "desktop"`) when done.

- [ ] **Step 9: Commit**

```bash
git add frontend/components/create "frontend/app/[chain]/create/page.tsx"
git commit -m "Create page: three numbered sections and a sticky live preview with the launch summary"
```

---

### Task 8: Operator notes

**Files:**
- Create: `docs/fee-modes-and-cto.md`

- [ ] **Step 1: Write the runbook**

Create `docs/fee-modes-and-cto.md` covering, in this order:
1. **Deploy:** apply `indexer/migrations/2026-10-02-launch-fee-mode-cto.sql` in the Supabase SQL editor; pull and rebuild the frontend (`cd ~/hoodxchange && git pull && cd frontend && npm run build && pm2 restart hoodxchange`); restart the indexer process (check its PM2 name with `pm2 ls` — do not guess).
2. **Backfill fee modes:** `cd indexer && npx tsx scripts/backfill-fee-mode.ts` (dry run, review the summary and any "unresolved"/"mismatch" lines), then `--apply`.
3. **Running a CTO:** in `/admin`, select the project → "Community takeover (CTO)": write the public reason (10–280 characters), set the community's description and links, then click the three steps in order (Deploy staking pool — skipped if one exists; Point the fees at it; Record the takeover). Each step needs the LaunchFactory owner wallet. A reload resumes from the first incomplete step. It cannot be undone; fees the creator had already accrued stay claimable by them.
4. **What changes publicly:** the gold CTO pill with date and reason on cards and the token page, staking appears on the token page, the creator panel explains the takeover, and the deployer can no longer edit the project's metadata.
5. **The AI wizard is gone:** `launch.hoodxchange.com` and `/launch` no longer exist; if the `launch` subdomain has a DNS record or a reverse-proxy entry, it can be removed. The `project_drafts` table was left in place.

- [ ] **Step 2: Commit**

```bash
git add docs/fee-modes-and-cto.md
git commit -m "Runbook: fee modes, the backfill, and running a community takeover"
```
