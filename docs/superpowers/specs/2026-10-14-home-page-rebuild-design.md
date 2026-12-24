# Home page rebuild — design

Date: 2026-10-14. Branch: `ignitionx`. Status: approved in conversation, section by section.

## Why

The home page (`frontend/app/[chain]/page.tsx`) still explains the platform as it worked before V2: a single-sided
Uniswap V3 position locked in FeeLocker, "half of LP fees burn supply and fund the platform", and a fee band
(`FeeSplitBand`) that reads the old FeeLocker split live. None of the V2 launch features appear: the pair choice, fee
routing, the creator tax, snipe protection, the public whitelist, stealth. The board cannot filter by any of them.

## Decisions (from the conversation)

| Question | Decision |
|---|---|
| Versions on the page | One platform, no version labels: the page describes everything Ignition X does today (V1 features plus V2 ones). |
| Depth | Restructure the page, not only the copy. |
| Layout | Hybrid: app-first top (as letscash.fun and ponsfamily.com/launchpad), compact explanatory sections below the board. |
| References | letscash.fun (spotlight + live trades feed, counters, board filters by pair/mode/market cap/date, cards or table, tax/burn badges) and ponsfamily.com/launchpad (trending top-10 strip with rolling digits, Near graduation tab, plain-language whitelist line on cards, Show more). |

## Page structure, top to bottom

### 1. Top (above the board)

1. **Ticker**: unchanged.
2. **Compact hero row**: replaces today's hero (the 400 px logo goes).
   - Left: "Launch. Trade. HODL.", one line of pitch, the no-mempool badge, buttons **Launch a token** and **How it
     works** (anchor to section 3A).
   - Right: four live counters: **Coins launched**, **Volume** (all time, USD), **Traders** (unique wallets),
     **Paid to holders** (staking rewards distributed, USD).
3. **Trending top 10**: one horizontal strip of ranked chips (rank, logo, ticker, market cap, 24h change), ranked by the
   existing `trendingScore`. Values roll digit by digit when they change; a chip links to the token page.
4. **Spotlight + live trades**, side by side on desktop:
   - **Spotlight** (left): one featured coin, switchable by small tabs: **Hot** (most trades 24h), **Largest** (market
     cap), **Newest**, **Near graduation** (highest bonding progress below graduated). Shows logo, name, ticker, age,
     pair; market cap and 24h change; volume 24h and all time; holders; where its fees go (stakers / creator / burn);
     creator tax if any; the whitelist line if one was used. A **Trade** button opens the token page.
   - **Live trades** (right): the latest trades across all coins: ticker, buy/sell, USD value, market cap at the trade,
     time ago. Filter chips **any / $100+ / $1k+**. Refreshes every 15 s; new rows slide in.

### 2. The board

1. Header "The board", the number of coins listed, the **Analytics** button (kept).
2. Tabs: **Trending · New · Near graduation · Graduated · All** ("Near graduation" is today's "Graduating", renamed; the
   tab semantics stay as today).
3. Filter bar:
   - **Pair**: any, then the pairs the V2 factory has enabled (read as the create page does), so new pairs appear by
     themselves. A launch made before V2 counts as pair ETH.
   - **Fees go to**: any / stakers / creator / burn.
   - **Creator tax**: any / none / with tax.
   - **Market cap**: any / under $10k / $10k–100k / over $100k.
   - **Launched**: any / 24 h / 7 days / 30 days.
   - **Sort**: market cap, newest, bonding progress, 24h change, most burned.
   - **Search**: name, ticker or address (as today).
   - **Cards / table** toggle.
   - All filter, sort, tab and view state lives in the page's query string, so a filtered view can be shared and
     survives a reload.
4. **Cards**: today's `TokenCard` plus a pair chip, a fees-go-to badge, a "% burned" figure on burn coins, and a
   plain-language whitelist line ("Whitelist used: the creator exempted 4 wallets from the launch snipe tax.") linking
   to the whitelist list on the token page. Existing tax and whitelist badges stay.
5. **Table view**: columns token, pair, market cap, 24h change, volume 24h, holders, fees go to, tax, age, bonding
   progress; sortable by column.
6. **Show more** loads 30 more coins at a time, replacing Previous/Next pages.
7. The "differentiators" grid under the board is removed (its content moves to section 3).

### 3. Below the board

**A. Launch your way** (anchor target of "How it works"). Eight option cards:
1. **Pick your pair**: ETH, USDG, cbBTC or a tokenized stock (SPY, NVDA, COIN, TSLA, AAPL). Every launch starts at the
   same ETH value and graduates at 4.2 ETH of value.
2. **Fair from block one**: no mempool, first-come ordering, so nobody can see a buy coming and get in front of it;
   plus a snipe tax on buys of 99% at launch falling to 0 within 3 seconds.
3. **Liquidity locked for good**: the whole supply goes into the pool at launch and can never be withdrawn.
4. **Route your fees**: the creator's share goes to stakers (default), the creator, or buy-back-and-burn.
5. **Optional creator tax**: 0–3% on top, with its own destination.
6. **Public whitelist**: up to 10 wallets exempt from the snipe tax, shown on the token page with what each bought.
7. **Stealth**: keep the coin off Ignition X's lists for up to 60 minutes; public on chain, its page works by direct
   link.
8. **First buy**: the creator buys in the launch transaction itself.
Footer: "0.0005 ETH creation fee + gas" and **Launch a token**.

**B. Where the fees go**: a diagram: every trade pays **1% in the pair token**; **0.5% to the platform** (fixed in the
contract, cannot change); **0.5% to the destination the creator chose**; **optional creator tax 0–3%** on top to its own
destination. Tabs stakers / creator / burn switch the diagram's destination. Numbers are constants mirroring the
contract (`BASE_FEE_BPS = 100`, `PLATFORM_SHARE_BPS = 50`, `MAX_CREATOR_TAX_BPS = 300` in
`v2/contracts/libraries/IgnitionXFeeMath.sol`). One line: "Coins launched before October 2026 keep their original fee
split, shown on each token's page." Replaces `FeeSplitBand` on the home page.

**C. Earn**: two cards:
- **Staking**: stake a coin, earn its pair currency (ETH, USDG, …); total paid to holders and the top 3 earners
  (reusing `RewardsGrid`); links to the stake page.
- **Token locker**: plain or vesting locks that earn yield while locked; lock V3/V4 LP positions and keep collecting
  their fees; links to the lock page.

**D. Tools**: tile grid: Swap & bridge, Multi-sender, LP pool, NFT launchpad, Profit calculator, Predictions, Token
locker, RWA (coming soon, not a link). Links through `featureHref` as today.

**Final call to action**: kept and shortened ("Light the fuse.", Launch a token, Swap).

Removed from the home page: the manifesto strip, both brand-banner sections, the How-it-works steps list,
`FairLaunchBand` (its point is card A2), `FeeSplitBand`, the differentiators grid. The components stay in the repo if
used elsewhere; a component used nowhere after the change is deleted.

## Architecture

### Components
`app/[chain]/page.tsx` becomes a short composition. New files in `frontend/components/home/`:
`HomeHero` (with counters), `TrendingStrip`, `RollingNumber` (digit roll; disabled under `prefers-reduced-motion`),
`Spotlight`, `LiveTrades`, `BoardFilters` (extends today's `FilterTabs` behaviour), `TokenTable`, `LaunchYourWay`,
`FeeRoutingDiagram`, `EarnSection`, `ToolsGrid`. Reused: `TokenCard` (extended), `RewardsGrid`, `AnalyticsModal`,
`Ticker`, `PageChrome`, `Nav`, `Reveal`, `Button`.

### Data
- **Trending strip, spotlight, board**: the launch list the page already loads (`useLaunchesWithStats`); no new
  queries. Filtering and sorting move into one pure function `filterLaunches(launches, params)` in
  `frontend/lib/home/filterLaunches.ts`, with `parseBoardParams` / `serializeBoardParams` for the query string.
- **Counters**: one SQL function `get_platform_stats(p_chain_id)` returning coins launched (excluding launches still
  in stealth), all-time volume in ETH value, unique trader wallets, and total paid to holders in ETH value, across all
  launches. The page converts ETH to USD with the WETH price it already reads.
- **Live trades**: one SQL function `get_recent_trades(p_chain_id, p_limit, p_min_eth)` returning the latest trades
  across all launches (token address, symbol, logo, side, value in ETH, market cap in ETH at the trade, timestamp,
  tx hash), excluding fee-liquidation rows and launches still in stealth. The page converts to USD and applies the
  $100 / $1k chips by converting the threshold to ETH.
- Both functions are in one migration under `indexer/migrations/`, granted to `anon` for read, run by the operator.
  The implementer reads the existing swaps / V2 tables and the existing stats RPCs (`get_hourly_stats`,
  `get_daily_stats`, `get_creator_leaderboard`) to source the values, and documents in the migration where each
  figure comes from.
- **Pairs** for the filter: the V2 factory's enabled pairs, read as the create page reads them.
- **Fee numbers**: constants (see 3B).

### Mobile
Hero stacks, counters in a 2×2 grid; trending strip scrolls horizontally; spotlight above live trades; the filter bar
folds behind a **Filters** button; the table keeps key columns (token, market cap, 24h, fees go to) and scrolls
horizontally; 16 px side gutters, no horizontal page scroll.

### Error and empty states
Counters and live trades show "—" and keep the page working if their function fails; the board keeps today's error and
empty messages; a filter combination with no results shows "No coins match these filters" and a **Clear filters**
button.

## Testing
- Unit tests: `filterLaunches` (each filter, sort, tab, search, combinations), `parseBoardParams` /
  `serializeBoardParams` round trip, the trade-size threshold conversion, counter formatting.
- SQL tests for both functions in the style of the existing indexer migration tests (pglite).
- `npx tsc --noEmit` and `npm run build` for the frontend.
- Visual check in the local preview at desktop and phone width; screenshots to the operator.

## Delivery
Built on `ignitionx`. The operator runs the migration, then pulls and rebuilds the site. Until the migration runs, the
counters and live trades show "—" and the rest of the page works.

## Out of scope
- Changes to the token page, create page or stake/lock pages beyond the card's links.
- New indexer work beyond the two read functions.
- Renaming or restyling the navigation.

## Changes made during planning
- The fourth counter is "Graduated" instead of "Paid to holders": reward currencies other than ETH have no ETH value in the database.
- Live trades show the coin's current market cap.
- The spotlight and the table show 7-day and all-time volume, because the launch list has no 24 h volume.
- The pair filter lists the pairs used by coins on the board.
- Recent trades come from a direct swaps query (no SQL function).
