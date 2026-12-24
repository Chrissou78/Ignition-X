# Multichain-ready platform — design

Date: 2026-10-21. Branch: `ignitionx`. Status: approved in conversation (chains: all eight listed below; scope:
"platform ready, deploy later"; model: one chain at a time with a picker).

## Why

Ignition X runs on Robinhood Chain (4663) only, and the code assumes it in many places
(`.superpowers/multichain-survey.md`, 2026-10-03):
- two hand-kept chain lists (`frontend/config/chains.ts`, `indexer/src/config/chains.ts`) that already drift (testnet
  factory 0x0707 vs 0x8D2b);
- `ChainUiConfig` requires V1 contract addresses (factory, FeeLocker, LiquidityFeeRouter…) that new chains will never
  have;
- `Nav.tsx` force-switches the wallet to the page's chain; there is no chain picker outside Swap;
- several history queries filter by pool or launch only, not by chain (useTradesHistory, useBurnHistory, useCandles,
  useStakingRewardHistory, `lib/api.ts` swaps-by-pool, usePoolLifetimeRewards, admin KYC and projects lists);
- Robinhood/ETH hard-codes: swap HUB_TOKENS, the GeckoTerminal network map, the admin fee-wallet Safe and
  `slug === "robinhood"`, useTokenList's Blockscout assumptions, the 4.2 ETH graduation constant, `useEthUsd`,
  "Robinhood" copy.

This round makes the platform ready for more chains without deploying anything: new chains appear as "coming soon",
and a later deployment fills in a chain's addresses and flips it to live.

## Decisions

| Question | Decision |
|---|---|
| Chains | Robinhood (live). Coming soon: Base (8453), Arbitrum One (42161), OP Mainnet (10), Unichain (130), Ethereum (1), BNB Smart Chain (56), Avalanche C-Chain (43114), Polygon PoS (137). |
| Scope | Platform ready; no contract deployment; contracts deployed per chain later, each with the operator's go-ahead. |
| Navigation | One chain at a time; the URL carries the chain (`/<chainId>`, `<feature>.ignition-x.com/<chainId>`); a picker in the nav switches it. No all-chains board. |
| New chains' launchpad | V2 only. V1 contracts and features (FeeLocker, V1 staking, LiquidityFeeRouter) stay Robinhood-only. |

## Design

### 1. One chain registry
- One file, `config/chains/registry.json` at the repo root, holds every chain's **public identity**: `chainId`,
  `routeSlug` (= chainId as a string), `slug` (internal, e.g. `base`; `robinhood` stays), `name`, `shortName`, logo
  path, `status` (`live` | `coming-soon`), `isTestnet`, native coin `{ symbol, decimals }`, wrapped native address
  (where known), public RPC URL, explorer URL, and `features` (the subset of
  `launchpad, swap, lock, pool, disperse, bet, nft, rwa, stake, leaderboard, calculator` that is live there; empty for a
  coming-soon chain).
- A generator script (`scripts/gen-chains.mjs`, same pattern as `scripts/gen-v2-abis.mjs`) writes typed copies for the
  frontend (`frontend/config/chains.generated.ts`) and the indexer (`indexer/src/config/chains.generated.ts`), so the two
  can no longer drift. Tests check the registry (unique ids and slugs, routeSlug = chainId, live chains have a full
  config, coming-soon chains have no feature).
- A **live** chain additionally has its full operational config (contract addresses, V1 addresses where it has V1,
  start blocks) in `frontend/config/chains.ts` / `indexer/src/config/chains.ts` as today, keyed by `slug`; identity
  fields come from the registry rather than being restated. `ChainUiConfig` keeps its shape for live chains, so the ~228
  existing call sites do not change.
- Testnet (46630) stays in the registry as live + `isTestnet`, as today.

### 2. Routing and coming-soon pages
- Every chain-scoped route resolves the chain through one function, `resolveChain(segment)` →
  `{ kind: "live", config } | { kind: "coming-soon", entry } | { kind: "unknown" }`.
- A server `app/[chain]/layout.tsx` (it exists for SEO metadata; extended) renders a **Coming soon on <Chain>** page for
  a coming-soon chain *before* any page code runs: chain logo and name, "Ignition X is coming to <Chain>", what will be
  available, a link back to Robinhood. Feature pages on a live chain that lacks that feature render the same component
  scoped to the feature ("Token locker is coming to Base").
- Metadata: coming-soon pages are `noindex` with no canonical (existing `NOINDEX`), and are not in the sitemap; the
  sitemap lists live, non-testnet chains only (it already skips testnets).
- `middleware.ts` and `lib/routes.ts` take their chain lists from the registry (`KNOWN_CHAIN_SLUGS`, the default
  chain), so `lock.ignition-x.com/8453` routes like `/4663` does today.
- `app/page.tsx` keeps redirecting to the default chain (Robinhood).

### 3. Chain picker and wallet
- A **chain picker** in the nav (desktop and mobile menu): every registry chain with its logo, live chains first,
  coming-soon ones marked "Soon". Choosing one navigates to the same feature on that chain (`featureHref` /
  `homeHref` with the new chain), or to the chain's home when the feature isn't live there.
- **Wallet:** the nav no longer force-switches the wallet to the page's chain (`Nav.tsx` ~36-51). The page's chain is
  the source of truth; the wallet is asked to switch when the user signs something there (BuySellPanel, TokenHeader,
  the swap page and the lock/stake flows already do; any write path that does not is fixed). When the connected wallet
  is on another chain, the nav shows a small "Wallet on <X> — switch" hint, never an automatic switch.
- `providers.tsx`: wagmi's chain list = live registry chains + the existing LI.FI bridge chains (deduplicated).

### 4. Data scoped by chain
- Every query listed under *Why* gets a chain filter (`chain_id = <chains.id of the page's chain>`), using the shared
  `getChainRowId` cache (`lib/chainRowId.ts`). Admin KYC and projects lists show a chain column and a chain filter.
- Database: no schema change. `chains` rows exist only for live chains; a coming-soon chain gets its row in the
  deployment that makes it live.
- Indexer: `INDEXER_CHAINS` already selects chains; the generated registry replaces its identity fields, and it indexes
  live chains only. Per-chain RPC override env (`RPC_URL_<SLUG>`) and the in-code limiter stay as they are (public RPC
  by default).

### 5. Per-chain constants
- Native coin: `useEthUsd` becomes `useNativeUsd(chain)` (price of the chain's wrapped native); "ETH" in amounts and
  labels comes from the registry's native symbol.
- Graduation threshold: `GRADUATION_ETH_THRESHOLD` (4.2) moves to a per-chain value in native units, Robinhood = 4.2.
  For BNB/AVAX/POL chains the value is decided at deployment (recorded as `null` = not deployed).
- Hard-codes become per-chain config: swap `HUB_TOKENS`, the GeckoTerminal and DexScreener network ids, the admin
  fee-wallet Safe (and the `slug === "robinhood"` checks), useTokenList's explorer API (Blockscout vs Etherscan-style),
  the moontok slug.
- Copy that names Robinhood where it means "this chain" uses the chain's name; brand copy and the independence notice
  stay.

## Testing
- Unit tests (standalone `npx tsx`): registry validation; `resolveChain`; picker target URL for each feature × chain
  status; chain-filter presence for each listed query builder where it is a pure function.
- `npx tsc --noEmit`, `npm run build`, indexer `test:launch`.
- Browser (local preview): `/4663` unchanged; `/8453` and `/8453/lock` show the coming-soon page; the picker switches
  chains; the wallet is not switched on navigation; no horizontal scroll at 375 px; Robinhood pages still index (title,
  canonical) and `/8453` is noindex.

## After this round (per chain, later)
Deploy V2 (factory, hook, escrow, staking, locker) with a Safe owner on that chain, fill its addresses and start block,
add its `chains` row, set its graduation value (non-ETH natives), flip it to `live` with the features that are deployed,
run its indexer. Each with the operator's go-ahead.

## Out of scope
- Deploying any contract; an all-chains board; moving predictions (probets) off Robinhood; cross-chain bridging beyond
  the existing LI.FI swap; V1 on new chains.
