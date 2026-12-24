# Multichain-Ready Platform Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Ignition X ready for more chains without deploying anything: one chain registry, eight "coming soon" chains with their own pages, a chain picker, every query scoped by chain, and per-chain constants in place of Robinhood/ETH hard-codes.

**Architecture:** A JSON registry at `config/chains/registry.json` is generated into typed copies for the frontend and the indexer. Live chains keep their full operational config (`ChainUiConfig`, unchanged shape) keyed by slug; coming-soon chains exist only in the registry, and a server layout shows them a coming-soon page before any feature code runs. The URL is the source of truth for the chain; the wallet is switched only when signing.

**Tech Stack:** Next.js 15.5 App Router, wagmi/viem, RainbowKit, Supabase (PostgREST), Node indexer, `npx tsx` test scripts.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-10-21-multichain-ready-design.md`.
- Chains (chainId, slug, name, native symbol): Robinhood `4663` `robinhood` "Robinhood Chain" ETH (live); Robinhood Testnet `46630` `robinhood-testnet` (live, testnet); coming soon: Base `8453` `base` ETH, Arbitrum One `42161` `arbitrum` ETH, OP Mainnet `10` `optimism` ETH, Unichain `130` `unichain` ETH, Ethereum `1` `ethereum` ETH, BNB Smart Chain `56` `bsc` BNB, Avalanche C-Chain `43114` `avalanche` AVAX, Polygon PoS `137` `polygon` POL.
- `routeSlug` = chainId as a string, for every chain. The internal `slug` stays the database key (`chains.slug`) and `RPC_URL_<SLUG>` env key.
- No deployment, no transaction, no database schema change. `chains` rows exist only for live chains.
- `ChainUiConfig` keeps its current shape for live chains; existing call sites must not need changes beyond those named in a task.
- Coming-soon chain pages are `noindex` with no canonical and are not in the sitemap.
- The wallet is never switched automatically on navigation; write paths switch to the page's chain before sending.
- Never put a key in a `NEXT_PUBLIC_` variable (memory rule). Public RPC URLs only in the registry.
- Tests are standalone `npx tsx <file>.test.mts` scripts printing `<name>: all ok`, importing with relative `.js` paths; library files import each other extensionless.
- Frontend typecheck `cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?` → `EXIT=0`; build `cd frontend && NODE_OPTIONS=--max-old-space-size=3072 npm run build`; indexer `cd indexer && npm run -s test:launch`.
- Commit on `ignitionx`, path-limited (never `git add -A`/`.`); never stage `types/ethers-contracts/**`, `frontend/tsconfig.tsbuildinfo`, `.superpowers/**`, `.env*`, `scripts/LaunchToken.standard-input.json`, `scripts/MSIMP-constructor-args.txt`, `docs/superpowers/specs/2026-09-18-perp-platform-design.md`. Do not push.

---

### Task 1: Chain registry and generator

**Files:**
- Create: `config/chains/registry.json`, `scripts/gen-chains.mjs`, `frontend/config/chains.generated.ts` (generated), `indexer/src/config/chains.generated.ts` (generated), `frontend/lib/chainRegistry.ts`
- Test: `frontend/lib/chainRegistry.test.mts`
- Modify: `frontend/config/chains.ts`, `indexer/src/config/chains.ts` (identity fields from the registry), `frontend/public/chains/` (logos)

**Interfaces:**
- Produces: `type ChainStatus = "live" | "coming-soon"`; `type FeatureKey = "launchpad" | "swap" | "lock" | "pool" | "disperse" | "bet" | "nft" | "rwa" | "stake" | "leaderboard" | "calculator"`; `interface RegistryChain { chainId: number; routeSlug: string; slug: string; name: string; shortName: string; logo: string; status: ChainStatus; isTestnet: boolean; native: { symbol: string; decimals: number }; wrappedNative: string | null; rpcUrl: string; explorerUrl: string; features: FeatureKey[] }`; `REGISTRY: RegistryChain[]` (generated); in `chainRegistry.ts`: `registryBySegment(segment: string): RegistryChain | undefined` (matches routeSlug or slug), `liveChains(): RegistryChain[]`, `pickerChains(): RegistryChain[]` (non-testnet, live first then coming-soon in registry order), `validateRegistry(list: RegistryChain[]): string[]` (problems; empty = valid).

- [ ] **Step 1: Write the registry**

`config/chains/registry.json` — an array. Robinhood and the testnet copy their current values from `frontend/config/chains.ts` (rpcUrl, explorerUrl, wethAddress as `wrappedNative`); `features` for Robinhood: every feature live today (check the current nav/feature list: `launchpad, swap, lock, pool, disperse, bet, nft, rwa, stake, leaderboard, calculator`); testnet: whatever the testnet config supports today. Coming-soon chains: `features: []`, `wrappedNative` the chain's canonical wrapped native (WETH on ETH chains, WBNB, WAVAX, WPOL — use the well-known addresses and verify each has code with one `eth_getCode` call on the chain's public RPC), and public RPC + explorer:

| slug | chainId | name | shortName | native | rpcUrl | explorerUrl |
|---|---|---|---|---|---|---|
| base | 8453 | Base | Base | ETH | https://mainnet.base.org | https://basescan.org |
| arbitrum | 42161 | Arbitrum One | Arbitrum | ETH | https://arb1.arbitrum.io/rpc | https://arbiscan.io |
| optimism | 10 | OP Mainnet | Optimism | ETH | https://mainnet.optimism.io | https://optimistic.etherscan.io |
| unichain | 130 | Unichain | Unichain | ETH | https://mainnet.unichain.org | https://uniscan.xyz |
| ethereum | 1 | Ethereum | Ethereum | ETH | https://ethereum-rpc.publicnode.com | https://etherscan.io |
| bsc | 56 | BNB Smart Chain | BNB Chain | BNB | https://bsc-dataseed.bnbchain.org | https://bscscan.com |
| avalanche | 43114 | Avalanche C-Chain | Avalanche | AVAX | https://api.avax.network/ext/bc/C/rpc | https://snowtrace.io |
| polygon | 137 | Polygon PoS | Polygon | POL | https://polygon-rpc.com | https://polygonscan.com |

Logos: `frontend/public/chains/<slug>.svg` (or `.png`). Source each from a permissively licensed official brand kit or an existing asset already in the repo (`grep -r "base.svg\|arbitrum" frontend/public frontend/components` — the swap ChainSelect may already have chain icons); note each source in the report. Robinhood keeps its existing logo path.

- [ ] **Step 2: Write the failing test**

`frontend/lib/chainRegistry.test.mts`:
```ts
import assert from "node:assert/strict";
import { REGISTRY } from "../config/chains.generated.js";
import { validateRegistry, registryBySegment, liveChains, pickerChains } from "./chainRegistry.js";

assert.deepEqual(validateRegistry(REGISTRY), [], "registry is valid");
assert.equal(registryBySegment("4663")?.slug, "robinhood");
assert.equal(registryBySegment("robinhood")?.chainId, 4663);
assert.equal(registryBySegment("8453")?.status, "coming-soon");
assert.equal(registryBySegment("nope"), undefined);
assert.ok(liveChains().every((c) => c.status === "live"));
const picker = pickerChains();
assert.ok(picker.every((c) => !c.isTestnet));
assert.equal(picker[0].slug, "robinhood");
assert.deepEqual(picker.filter((c) => c.status === "coming-soon").map((c) => c.slug),
  ["base", "arbitrum", "optimism", "unichain", "ethereum", "bsc", "avalanche", "polygon"]);

// validateRegistry catches problems
const bad = [...REGISTRY, { ...REGISTRY[0] }];
assert.ok(validateRegistry(bad).some((p) => /duplicate/i.test(p)));
assert.ok(validateRegistry([{ ...REGISTRY[0], routeSlug: "x" }]).some((p) => /routeSlug/i.test(p)));
assert.ok(validateRegistry([{ ...REGISTRY.find((c) => c.slug === "base")!, features: ["swap"] }]).some((p) => /coming-soon/i.test(p)));
console.log("chainRegistry: all ok");
```

- [ ] **Step 3: Run it to verify it fails** — `cd frontend && npx tsx lib/chainRegistry.test.mts` → FAIL (module not found).

- [ ] **Step 4: Implement**

`scripts/gen-chains.mjs`:
```js
// Copies config/chains/registry.json into typed modules for the frontend and the indexer, so neither restates chain
// identity by hand. Re-run after editing the registry:  node scripts/gen-chains.mjs
import { readFileSync, writeFileSync } from "node:fs";

const reg = JSON.parse(readFileSync("config/chains/registry.json", "utf8"));
const body =
  `// GENERATED by scripts/gen-chains.mjs from config/chains/registry.json. Do not edit.\n` +
  `export type ChainStatus = "live" | "coming-soon";\n` +
  `export type FeatureKey = "launchpad" | "swap" | "lock" | "pool" | "disperse" | "bet" | "nft" | "rwa" | "stake" | "leaderboard" | "calculator";\n` +
  `export interface RegistryChain { chainId: number; routeSlug: string; slug: string; name: string; shortName: string; logo: string; status: ChainStatus; isTestnet: boolean; native: { symbol: string; decimals: number }; wrappedNative: string | null; rpcUrl: string; explorerUrl: string; features: FeatureKey[] }\n` +
  `export const REGISTRY: RegistryChain[] = ${JSON.stringify(reg, null, 2)};\n`;
writeFileSync("frontend/config/chains.generated.ts", body);
writeFileSync("indexer/src/config/chains.generated.ts", body);
console.log(`wrote ${reg.length} chains`);
```

`frontend/lib/chainRegistry.ts`:
```ts
// The chain registry (config/chains/registry.json, generated into config/chains.generated.ts): every chain the site
// knows, live or coming soon. Live chains also have a full ChainUiConfig in config/chains.ts.
import { REGISTRY, type RegistryChain } from "../config/chains.generated";

export type { RegistryChain };

export function registryBySegment(segment: string): RegistryChain | undefined {
  return REGISTRY.find((c) => c.routeSlug === segment || c.slug === segment);
}

export function liveChains(): RegistryChain[] {
  return REGISTRY.filter((c) => c.status === "live");
}

/** The chains the picker offers: mainnets only, live ones first, then coming soon, each group in registry order. */
export function pickerChains(): RegistryChain[] {
  const main = REGISTRY.filter((c) => !c.isTestnet);
  return [...main.filter((c) => c.status === "live"), ...main.filter((c) => c.status !== "live")];
}

export function validateRegistry(list: RegistryChain[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  for (const c of list) {
    for (const k of [`id:${c.chainId}`, `slug:${c.slug}`]) seen.set(k, (seen.get(k) ?? 0) + 1);
    if (c.routeSlug !== String(c.chainId)) problems.push(`${c.slug}: routeSlug must equal the chain id`);
    if (c.status === "coming-soon" && c.features.length > 0) problems.push(`${c.slug}: a coming-soon chain has no live feature`);
    if (!/^https:\/\//.test(c.rpcUrl) || !/^https:\/\//.test(c.explorerUrl)) problems.push(`${c.slug}: rpcUrl and explorerUrl must be https`);
    if (/alchemy|infura|quiknode|drpc|helius|ankr\.com\/[a-f0-9]{16,}/i.test(c.rpcUrl)) problems.push(`${c.slug}: rpcUrl must be a public endpoint (no keyed provider)`);
  }
  for (const [k, n] of seen) if (n > 1) problems.push(`duplicate ${k}`);
  return problems;
}
```

Then run `node scripts/gen-chains.mjs`.

In `frontend/config/chains.ts` and `indexer/src/config/chains.ts`, derive the identity fields of each live config from the registry instead of restating them (name, chainId, routeSlug, rpcUrl, explorerUrl, isTestnet; frontend `nativeCurrencyLabel` from `native.symbol`) — e.g. `const id = (slug: string) => REGISTRY.find((c) => c.slug === slug)!;` and spread its fields. Keep every other field (contract addresses, start blocks) where it is. Add, in the frontend file, an assertion at module load (dev only is fine) that every live registry chain has a `ChainUiConfig` and vice versa. Fix the documented testnet drift (frontend factory `0x0707…` vs indexer `0x8D2b…`): read both on-chain (which one has a `LaunchFactory` deployed and was used most recently on 46630) and make both files agree; report what you found.

- [ ] **Step 5: Run the test, typecheck, indexer tests** — test prints `chainRegistry: all ok`; `EXIT=0`; `test:launch` passes.

- [ ] **Step 6: Commit**

```bash
git add config/chains/registry.json scripts/gen-chains.mjs frontend/config/chains.generated.ts indexer/src/config/chains.generated.ts frontend/lib/chainRegistry.ts frontend/lib/chainRegistry.test.mts frontend/config/chains.ts indexer/src/config/chains.ts frontend/public/chains
git commit -m "Chain registry: one list of chains (Robinhood live, eight coming soon) generated for the site and the indexer"
```

---

### Task 2: Chain resolution, coming-soon pages, routing

**Files:**
- Create: `frontend/lib/resolveChain.ts`, `frontend/components/ComingSoonChain.tsx`
- Test: `frontend/lib/resolveChain.test.mts`
- Modify: `frontend/app/[chain]/layout.tsx`, every feature `layout.tsx` under `frontend/app/[chain]/*/` that exists (from the SEO work), `frontend/middleware.ts` (chain lists from the registry), `frontend/lib/routes.ts` (default chain from the registry), `frontend/app/sitemap.ts` (live, non-testnet only), `frontend/lib/seo/routeMetadata.ts`

**Interfaces:**
- Consumes: `registryBySegment`, `RegistryChain`, `FeatureKey` (Task 1); `getChainConfig` (existing); `NOINDEX` (`lib/seo/pageMetadata.ts`).
- Produces: `type ResolvedChain = { kind: "live"; entry: RegistryChain; config: ChainUiConfig } | { kind: "coming-soon"; entry: RegistryChain } | { kind: "unknown" }`; `resolveChain(segment: string): ResolvedChain`; `featureAvailable(entry: RegistryChain, feature: FeatureKey): boolean`; `<ComingSoonChain entry={…} feature?={FeatureKey} />`.

- [ ] **Step 1: Failing test** `frontend/lib/resolveChain.test.mts`:
```ts
import assert from "node:assert/strict";
import { resolveChain, featureAvailable } from "./resolveChain.js";

const live = resolveChain("4663");
assert.equal(live.kind, "live");
assert.equal(live.kind === "live" && live.config.chainId, 4663);
assert.equal(resolveChain("robinhood").kind, "live");
const soon = resolveChain("8453");
assert.equal(soon.kind, "coming-soon");
assert.equal(resolveChain("999999").kind, "unknown");
assert.equal(live.kind === "live" && featureAvailable(live.entry, "lock"), true);
assert.equal(soon.kind === "coming-soon" && featureAvailable(soon.entry, "lock"), false);
console.log("resolveChain: all ok");
```
`resolveChain.ts` must import `getChainConfig` relatively so the tsx test loads it; if `config/chains.ts` cannot be loaded by tsx (path aliases), move the lookup into a function parameter and test with a stub, keeping the default export path for the app.

- [ ] **Step 2: Implement `resolveChain.ts`** — registry lookup first; `live` only if `getChainConfig(entry.slug)` exists (a live registry entry without config is a bug: return `unknown` and log once).

- [ ] **Step 3: `ComingSoonChain.tsx`** — server-renderable, uses `PageChrome` and `Nav activeChainSlug="robinhood"` (the default live chain, so the nav works), centred panel: chain logo (64 px), "Ignition X is coming to {name}" (or "{Feature} is coming to {name}" when `feature` is given), one line "Launches, trading and staking will open here once the contracts are deployed on {name}.", a list of what is live today on Robinhood Chain, a primary button to the same feature on Robinhood (`featureHref`/`homeHref` with `robinhood`), and a link to `x.com/IgnitionXLP` for announcements. Use existing UI components (`Button`, `Panel`) and theme classes; 16 px gutters; no horizontal scroll at 375 px.

- [ ] **Step 4: Layout gate** — `app/[chain]/layout.tsx`: resolve the chain; `unknown` → `notFound()`; `coming-soon` → render `<ComingSoonChain entry={…} />` instead of `children`; `generateMetadata` returns `NOINDEX` (with title "Coming soon on {name}") for coming-soon. Each feature layout under `app/[chain]/<feature>/` (lock, stake, swap, pool, disperse, create, leaderboard, calculator, bet, nft, rwa): for a live chain whose registry `features` lacks that feature, render `<ComingSoonChain entry feature="…" />` and return noindex metadata. Map routes to features: `create`/board/token → `launchpad`.

- [ ] **Step 5: Middleware, routes, sitemap** — `middleware.ts` builds `KNOWN_CHAIN_SLUGS` from the registry (both `slug` and `routeSlug` of every chain, live or coming soon), so `lock.ignition-x.com/8453` rewrites to `/8453/lock` and reaches the coming-soon page. `lib/routes.ts` and `middleware.ts` take the default chain from the first live non-testnet registry entry (Robinhood). `app/sitemap.ts` iterates live non-testnet chains only. `routeMetadata.ts` returns noindex for a non-live chain.

- [ ] **Step 6: Checks** — test passes; tsc `EXIT=0`; dev server: `/4663` and `/4663/lock` unchanged (title and canonical as before); `/8453` and `/8453/lock` show the coming-soon page with `noindex, nofollow` and no canonical; `/999999` → 404; `/sitemap.xml` has no `8453`. Stop the server.

- [ ] **Step 7: Commit** (paths above) — "Coming-soon chains: /8453 and every feature on a chain that is not live show a coming-soon page (noindex); routing and sitemap read the registry".

---

### Task 3: Chain picker and wallet behaviour

**Files:**
- Create: `frontend/components/ChainPicker.tsx`, `frontend/lib/chainSwitchHref.ts`
- Test: `frontend/lib/chainSwitchHref.test.mts`
- Modify: `frontend/components/Nav.tsx`, `frontend/app/providers.tsx`, write paths found in Step 4

**Interfaces:**
- Consumes: `pickerChains`, `RegistryChain` (Task 1); `featureAvailable` (Task 2); `featureHref`, `homeHref` (`lib/routes.ts`).
- Produces: `chainSwitchHref(target: RegistryChain, currentFeature: FeatureKey | null, subdomain: string): string` — the same feature on the target chain when the target is live and has it; otherwise the target chain's home (`homeHref`), which shows its coming-soon page if needed.

- [ ] **Step 1: Failing test** for `chainSwitchHref`: live target with the feature → feature URL with the target's routeSlug; live target without it → home; coming-soon target → its home URL (`/8453` on the apex; `https://ignition-x.com/8453` from a subdomain); default chain omits the segment on feature subdomains exactly as `featureHref` does today.

- [ ] **Step 2: Implement** `chainSwitchHref.ts` (pure, relative imports) and `ChainPicker.tsx`: a button showing the current chain's logo + short name opening a menu (keyboard accessible: `aria-haspopup="listbox"`, arrow keys, Escape; `role="option"` + `aria-selected`), live chains then a "Coming soon" group with a "Soon" tag. Selecting navigates with `window.location.assign(chainSwitchHref(...))` (cross-subdomain safe). Place it in `Nav.tsx` next to the wallet button on desktop and at the top of the mobile menu. Determine the current feature from `subdomain`/`pathname` the way Nav already does for its active link.

- [ ] **Step 3: Stop the forced switch** — remove the `useEffect` in `Nav.tsx` that calls `switchChain` on navigation (the block commented "Every launchpad page is bound to one chain, so the wallet is pulled back…"). Replace it with a passive hint: when connected and `chainId !== page chain` and not on swap, show a small "Wallet on {wallet chain name} · Switch" button in the nav that calls `switchChain({ chainId: page chain })` on click only.

- [ ] **Step 4: Write paths switch before sending** — find every write: `git grep -n "useWriteContract\|writeContract(\|sendTransaction(\|useSendTransaction" -- frontend/components frontend/app frontend/hooks`. For each, confirm it either passes `chainId` to the write (wagmi then prompts a switch) or calls `switchChainAsync({ chainId })` first. Fix the ones that do neither by passing `chainId: chainConfig.chainId` to the write call. List every write path and its status in the report.

- [ ] **Step 5: wagmi chains** — `providers.tsx`: the wagmi chain list = every live non-testnet registry chain (via the existing `toViemChain`) + the existing LI.FI bridge chains, deduplicated by id; do not add coming-soon chains that are already in the bridge list twice.

- [ ] **Step 6: Checks** — tests; tsc; dev server in the browser pane at desktop and 375 px: the picker lists Robinhood then the eight coming-soon chains; choosing Base from `/4663/lock` lands on `/8453/lock` (coming-soon page); choosing Robinhood from there returns to `/4663/lock`; keyboard navigation works; no horizontal scroll. (A wallet cannot be connected in the preview; cover Step 3/4 by reading code.) Stop the server.

- [ ] **Step 7: Commit** — "Chain picker in the nav; the wallet is no longer switched on navigation, only before a write".

---

### Task 4: Data scoped by chain

**Files:**
- Modify: `frontend/hooks/useTradesHistory.ts`, `frontend/hooks/useBurnHistory.ts`, `frontend/hooks/useCandles.ts`, `frontend/hooks/useStakingRewardHistory.ts`, `frontend/lib/api.ts` (~line 164, swaps by pool), `frontend/hooks/usePoolLifetimeRewards.ts`, the admin KYC and projects routes and their admin UI (`frontend/app/api/admin/kyc/applications/route.ts`, `frontend/app/api/admin/projects/route.ts`, `frontend/app/admin/page.tsx`)
- Test: a pure query-builder test where the filter is built in a function (add one if a hook builds its filter inline: extract `xxxFilter(chainRowId, …)` and test it)

**Interfaces:**
- Consumes: `getChainRowId(queryClient, slug)` (`frontend/lib/chainRowId.ts`).

- [ ] **Step 1:** For each file, read the query; add `.eq("chain_id", chainRowId)` (PostgREST) or the RPC's chain parameter where the table has a `chain_id` column (check `.superpowers/public-schema.sql` for each table; for tables without one, filter through the parent: e.g. `swaps` has `chain_id`; candles/burns/rewards — check; if a table has no chain column and no FK path, record it in the report rather than inventing a schema change). Resolve `chainRowId` through `getChainRowId` (one cached lookup). Hooks take the `ChainUiConfig` they already receive; add it where they don't.
- [ ] **Step 2:** Admin lists: KYC applications and projects get a chain column and a chain filter (default: all chains; the filter is a select of live chains).
- [ ] **Step 3:** Tests for any extracted filter builders; tsc; dev server: token page (trades, candles, burns), stake page (reward history) and pool page still show the same data for Robinhood (compare row counts before/after with a quick curl of the PostgREST query or by reading the page). Stop the server.
- [ ] **Step 4: Commit** — "Every history query is scoped to the page's chain".

---

### Task 5: Per-chain constants

**Files:**
- Create: `frontend/config/chainConstants.ts`
- Test: `frontend/config/chainConstants.test.mts`
- Modify: `frontend/app/[chain]/swap/page.tsx` (`HUB_TOKENS`), `frontend/lib/geckoterminal.ts`, `frontend/components/swap/PriceChart.tsx`, `frontend/app/api/admin/fee-wallets/route.ts` (`ROBINHOOD_MULTISIG`, `slug === "robinhood"`), `frontend/hooks/useTokenList.ts` (explorer API kind, `OBSOLETE_TOKEN_ADDRESSES` per chain), `frontend/lib/launchConstants.ts` + `frontend/lib/v2/tokenPage.ts` + `frontend/app/[chain]/calculator/page.tsx` (graduation per chain), `frontend/lib/probets/useEthUsd.ts` and its callers, `frontend/app/docs/page.tsx` + `frontend/app/kyc/page.tsx` (`activeChainSlug="robinhood"` → default chain from the registry), any "Robinhood" copy that means "this chain"

**Interfaces:**
- Produces: `interface ChainConstants { hubTokens: `0x${string}`[]; geckoterminalNetwork: string | null; dexscreenerSlug: string | null; feeSafe: `0x${string}` | null; explorerApi: { kind: "blockscout" | "etherscan"; base: string } | null; graduationNative: number | null; obsoleteTokens: string[] }`; `chainConstants(slug: string): ChainConstants` (defaults for unknown: empty / null); `useNativeUsd(chain: ChainUiConfig): number | undefined` (rename of `useEthUsd`, reading the chain's wrapped native).

- [ ] **Step 1:** Failing test: Robinhood's constants equal today's values (hub tokens = current `HUB_TOKENS.robinhood`, gecko network = current map value, feeSafe `0x72388d2b7ABaC743107a3251C6652B9d49C215C4`, graduation 4.2, explorer Blockscout at `https://robinhoodchain.blockscout.com`); `chainConstants("base").graduationNative === null`; unknown slug → all-empty defaults.
- [ ] **Step 2:** Implement `chainConstants.ts` with Robinhood and testnet values moved from their current places (copy exactly), and entries for the eight coming-soon chains with `geckoterminalNetwork`/`dexscreenerSlug` filled with each service's network id (`base`, `arbitrum`, `optimism`, `unichain`, `eth`/`ethereum`, `bsc`, `avax`/`avalanche`, `polygon_pos`/`polygon` — check each service's id list) and every other field null/empty.
- [ ] **Step 3:** Replace each hard-code with the lookup. `GRADUATION_ETH_THRESHOLD` stays exported (= Robinhood's value) for V1 maths that only run on Robinhood; V2 and the calculator read `chainConstants(chain.slug).graduationNative ?? GRADUATION_ETH_THRESHOLD`. Labels that say "ETH" for amounts on a chain page use `chain.nativeCurrencyLabel` (already in `ChainUiConfig`, now from the registry).
- [ ] **Step 4:** Tests; tsc; build; dev server: swap page routes on Robinhood as before; admin fee-wallets route unchanged output for Robinhood (curl with admin auth is not possible — read code); calculator and token page show 4.2. Stop the server.
- [ ] **Step 5: Commit** — "Robinhood/ETH hard-codes become per-chain constants (hub tokens, chart network, fee Safe, explorer API, graduation, native price)".

---

### Task 6: Indexer reads the registry; docs

**Files:**
- Modify: `indexer/src/config/chains.ts` (live chains only for `enabledChains`), `indexer/src/index.ts` (or wherever `INDEXER_CHAINS` is parsed), `README` or `docs/` deployment notes
- Create: `docs/multichain/adding-a-chain.md`

- [ ] **Step 1:** The indexer's chain selection ignores any registry chain that is not live, even if named in `INDEXER_CHAINS` (log a warning naming it). Test: extend or add a small pure test for the selection function.
- [ ] **Step 2:** `docs/multichain/adding-a-chain.md`: the checklist from the spec's "After this round" — deploy V2 with a Safe owner, record addresses and start block in `config/chains.ts` (frontend + indexer), add the `chains` row (SQL template), set `graduationNative` and the other constants, set `status: live` and `features`, `node scripts/gen-chains.mjs`, add the chain to `INDEXER_CHAINS`, rebuild, restart. Include the operator commands.
- [ ] **Step 3:** `test:launch`; commit — "Indexer indexes live registry chains only; adding-a-chain checklist".

---

### Task 7: Whole-site verification

- [ ] **Step 1:** All frontend tests (`for t in lib/*.test.mts lib/home/*.test.mts lib/seo/*.test.mts config/*.test.mts; do npx tsx $t || exit 1; done`), tsc, build, `test:launch`.
- [ ] **Step 2:** Browser pane, desktop and 375 px: home, lock, stake, swap, token page on Robinhood unchanged (titles, canonicals, data); `/8453`, `/8453/lock`, `/56` coming-soon pages; picker round trip; no console errors; no horizontal scroll. Screenshots of the picker open and of a coming-soon page.
- [ ] **Step 3:** `grep -rlE "alchemy|infura|quiknode|drpc" frontend/.next/static` returns nothing.
- [ ] **Step 4:** Fix anything found (commit per fix), then report.
