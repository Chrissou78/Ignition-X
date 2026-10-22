# Adding a chain to Ignition X

A checklist for the operator. Each chain is its own piece of work and each step that touches the chain
or production needs your go-ahead. Do the steps in order. The chain stays `coming-soon` (invisible to
users, ignored by the indexer) until step 7.

Words used below:

- **slug**: the chain's internal name, such as `bsc`. It is the `chains.slug` value in the database,
  the key in the config files, and part of the `RPC_URL_<SLUG>` setting. The public URL uses the chain
  id instead (`/56`).
- **registry**: `config/chains/registry.json`. The one place a chain's identity lives (name, chain id,
  native currency, public RPC, explorer, status, features).

The chains already in the registry as `coming-soon`: `base`, `arbitrum`, `optimism`, `unichain`,
`ethereum`, `bsc` (BNB), `avalanche` (AVAX), `polygon` (POL).

## 1. Deploy V2 with a Safe as owner

Follow `v2/README-deploy.md` ("Adding a chain later" and then the runbook from step 1). In short:

1. Add an entry for the chain in `v2/scripts/chains.ts` and a network in `v2/hardhat.config.js`.
2. Create the owner Safe on the new chain first. Its address is `V2_OWNER_SAFE`. The fee wallet
   should be a Safe as well, because it receives creation fees in the native currency.
3. Rehearse on a fork, deploy, check, and have the Safe accept ownership (steps 1 to 4 of the runbook).
4. Verify the sources (step 5 of the runbook).

Keep what the deploy prints: the deployment record (like `v2/scripts/deployed.robinhood.json`), the
block of the first deployment transaction (the start block), and the Safe address.

Known gap: `scripts/gen-v2-abis.mjs` reads only `v2/scripts/deployed.robinhood.json` and writes a
single-chain `v2Deployments` into `indexer/src/v2/generated.ts` and `frontend/config/v2.generated.ts`.
Before the second chain's V2 addresses can be recorded, that script needs to read one record per chain.
Do this as part of the chain's work, then run it.

## 2. Record addresses and the start block

Two config files, kept in step. A stale value in one of them fails silently (the site and the indexer
disagree about which contract is the factory).

- **Frontend:** `frontend/config/chains.ts`. Add an entry spread from `identity("<slug>")`, then fill
  the contract addresses (factory, fee locker, swap router, Uniswap factory, position manager,
  quoter, V4 pool manager and friends, platform fee router, platform fee recipient, and so on). Copy
  the shape of the existing `robinhood` entry. Leave out the features that are not deployed there (NFT,
  music, lockers).
- **Indexer:** `indexer/src/config/chains.ts`. Add an entry to `CHAIN_DEFS`, spread from
  `identity("<slug>")`, with `factoryAddress`, `wethAddress` (it must equal the registry's
  `wrappedNative`, or the process refuses to start), `platformFeeRouterV2Address`,
  `liquidityFeeRouterAddress`, `disperseAddress`, `confirmations`, and `startBlock` (the block of the
  first deployment transaction, so the indexer does not scan from genesis).
- **V2 addresses:** regenerated in step 1 (`v2.generated.ts`).

Both files check at start-up that the live chains in the registry and the configured chains are the
same list. They throw if they differ, so a half-added chain cannot ship by accident.

Also set `wrappedNative` in the registry entry if it is `null` (see step 7).

## 3. The `chains` row

The database needs one row per chain. Check the table first, so the new row follows the same pattern:

```sql
select * from chains order by id;
```

The indexer creates the row itself the first time it starts with the chain enabled, if none exists.
To create it ahead of time (so the site can read the chain before the indexer has run), use this
template. Replace every value in angle brackets. Do not set `id` by hand unless the existing rows show
a pattern you need to follow.

```sql
insert into chains (slug, chain_id, name, rpc_url, factory_address, weth_address, confirmations, last_indexed_block)
values (
  '<slug>',                 -- e.g. 'bsc'; must match the registry and both chains.ts files exactly
  <chain id>,               -- e.g. 56
  '<name>',                 -- e.g. 'BNB Chain'
  '<public rpc url>',       -- public endpoint only, never one with a key in it
  '<LaunchFactory address>',
  '<wrapped native address>',
  1,                        -- confirmations the indexer waits for
  <start block>             -- the block from step 1; same value as startBlock in the indexer config
);
```

If the chain's columns differ from this list in production, trust the output of the `select` above and
keep the same columns for the new row.

## 4. Chain constants (`frontend/config/chainConstants.ts`)

Replace the chain's `comingSoon(...)` line with a full entry. A field left `null` or empty means "this
chain has no such feature"; nothing falls back to another chain's value.

| Field | What to put |
|---|---|
| `hubTokens` | Extra tokens the swap router may route through as a second hop, beyond the wrapped native. Only tokens with real liquidity against the wrapped native or the common pairs. Empty is fine. |
| `geckoterminalNetwork`, `dexscreenerSlug` | Already filled for the coming-soon chains. Leave them. |
| `feeSafe` | The platform fee Safe on this chain (the fee wallet from step 1). The admin fee-wallets view reads its balances. `null` hides it. |
| `explorerApi` | `{ kind: "blockscout", base: "<explorer url>" }` for Blockscout chains. `etherscan` is accepted by the type but the token list only implements `blockscout`, so on an Etherscan-style explorer (BscScan, Snowtrace, PolygonScan) leave it `null` or add that support first. |
| `graduationNative` | See below. |
| `obsoleteTokens` | Empty. |

**`graduationNative` has to be decided on purpose for BNB, AVAX and POL.** It is the amount of the
chain's native currency at which a launch graduates. The platform default is 4.2, which is the
Robinhood figure in ETH. 4.2 BNB, 4.2 AVAX or 4.2 POL are very different amounts of money from 4.2
ETH (BNB is worth a few hundred dollars each, AVAX and POL far less), so leaving it `null` on those
chains would make launches graduate at a nonsensical value. Choose the dollar figure you want
graduation to correspond to, convert it at the current native price, round it, and confirm it matches
what the deployed factory itself enforces on that chain (the contract is the authority; the number
here drives the progress bar and the market-cap maths). Then update
`config/chainConstants.test.mts` if it asserts on the chain. Chains whose native is ETH (Base,
Arbitrum, Optimism, Unichain, Ethereum) can use the default of 4.2 if you want the same threshold.

Run `cd frontend && npm run -s test:unit` after editing.

## 5. Switch the ETH labels (non-ETH chains only)

Skip this step for a chain whose native currency is ETH. For BNB, AVAX and POL, see "Before going
live on a non-ETH chain" at the end of this document. Do it before step 7.

## 6. Test it while it is still `coming-soon`

Nothing is public yet. Build locally, then check that:

- `cd frontend && npm run -s test:unit` and `cd indexer && npm run -s test:launch` pass;
- the indexer starts with the new chain named in `INDEXER_CHAINS` and logs a warning that it is not
  live (it is ignored; that confirms the guard works).

## 7. Go live

1. In `config/chains/registry.json`, for the chain:
   - set `"status": "live"`;
   - set `"features"` to only the features actually deployed on that chain. Possible values:
     `launchpad`, `swap`, `lock`, `pool`, `disperse`, `bet`, `nft`, `rwa`, `stake`, `leaderboard`,
     `calculator`;
   - make sure `wrappedNative` is the real wrapped-native address (it must equal `wethAddress` in
     both `chains.ts` files);
   - make sure `rpcUrl` and `explorerUrl` are correct.
2. Regenerate the typed copies:

   ```bash
   node scripts/gen-chains.mjs
   ```

   This rewrites `frontend/config/chains.generated.ts` and `indexer/src/config/chains.generated.ts`.
   Commit them with the registry.
3. Run the checks again (step 6).

## 8. Tell the indexer about it

The indexer indexes a chain only if it is **live in the registry**, **configured** in
`indexer/src/config/chains.ts`, and (when `INDEXER_CHAINS` is set) **named in it**. Naming a chain that
is not live is ignored with a warning, and naming a slug nobody knows is warned about too. If nothing
valid is left in the list, the indexer refuses to start.

1. Find where `INDEXER_CHAINS` is set on the server (usually the indexer's `.env`):

   ```bash
   grep INDEXER_CHAINS ~/ignitionx/indexer/.env
   ```

2. Add the new slug to the comma-separated list, keeping the chains already there, for example
   `INDEXER_CHAINS=robinhood,bsc`. Do not drop a chain from the list unless you mean to stop
   indexing it.
3. Optional: `RPC_URL_<SLUG>` overrides the RPC for one chain. The slug is upper-cased with dashes as
   underscores: `RPC_URL_BSC`, `RPC_URL_AVALANCHE`, `RPC_URL_POLYGON`. **Use a public RPC only.** The
   indexer is built around public endpoints and an in-code request limiter; never put a keyed or
   private provider URL in the indexer's environment. If the default public RPC in the registry
   rate-limits, pick another public endpoint for that chain.

## 9. Rebuild the site and restart the indexer

On the server, as the deploy user, after pushing the commits:

```bash
cd ~/ignitionx && git pull && cd frontend && NODE_OPTIONS=--max-old-space-size=3072 npm run build && pm2 restart ignitionx
```

```bash
pm2 restart hoodxchange-indexer
```

(If you changed `INDEXER_CHAINS` in pm2's own environment rather than in the `.env` file, restart with
`pm2 restart hoodxchange-indexer --update-env`.)

Then check the logs for `Starting indexer for N chain(s): ...` listing the new chain, and that no
`[config]` warning names it:

```bash
pm2 logs hoodxchange-indexer --lines 50 --nostream
```

## 10. Check afterwards

- The chain's page loads under its chain-id route (for example `/56`), the picker shows it, and a
  launch can be created and traded on a test token.
- The `chains` row's `last_indexed_block` is moving.
- If something is wrong, remove the chain from `INDEXER_CHAINS` and restart the indexer, or set
  `"status": "coming-soon"` in the registry, run `node scripts/gen-chains.mjs`, and rebuild. Both
  leave the data in place.

---

## Before going live on a non-ETH chain

Several screens still print "ETH" or use the ETH icon. They are correct for the chains that exist
today (all ETH) and wrong on BNB, AVAX and POL. Before one of those chains goes `live`, switch each
of these to the chain's `nativeCurrencyLabel` (the registry's `native.symbol`) and check the page on
that chain:

- `frontend/components/token/TradesTable.tsx`
- `frontend/components/token/TokenHeader.tsx`
- `frontend/components/v2/V2TokenView.tsx` (the "ETH market cap" label)
- `frontend/components/v2/PairChoice.tsx`
- `frontend/components/create/LaunchSummary.tsx`
- the lock page (`frontend/app/[chain]/lock/page.tsx`)
- `frontend/components/lock/NFTLockPanel.tsx`
- `frontend/components/lock/V2LockActions.tsx`
- the NFT pages (`frontend/app/[chain]/nft/**`)
- the eth/weth icons in `frontend/hooks/useTokenList.ts`: use the chain's own native and wrapped-native
  icons (or a neutral placeholder), not the ETH and WETH ones.

Also check, for those chains: amounts shown in "ETH" in any other component (search the frontend for
`ETH` in text strings and `formatEther`), and the graduation value from step 4.
