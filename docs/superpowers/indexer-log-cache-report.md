# Indexer: per-pass log cache (fewer eth_getLogs per pass)

Branch `ignitionx`, 2026-10-12. Not pushed, not deployed.

## Problem

Each indexer pass made about 15 `eth_getLogs` requests: one per V1 section (launches, FeeLocker, pool swaps,
SwapExecuted, transfers, staking, NFT factory, the two V1 locker queries, the V2 locker) and four in the V2 pass
(core, receivers, PoolManager swaps, transfers). The limiter in `src/lib/rpcTransport.ts` starts `eth_getLogs`
at most one per `RPC_LOGS_INTERVAL_MS` (2 s), so a pass spent about 30 s just queueing. With the 12 s poll pause
on top, the live lag sat at 550-970 blocks (about 1-1.5 minutes at about 10 blocks/s).

## Design

### 1. `src/lib/logCache.ts`: one cache per pass

- `prefetch(fromBlock, toBlock, sources)` sends one `eth_getLogs` per source (chunked to `CHUNK_SIZE` addresses).
  The request body is the one viem's `getLogs` sends (`topics: []` when there is no filter), and the logs are run
  through viem's `formatLog`, as `getLogs` does.
- `getLogs(params)` is a drop-in for `client.getLogs`:
  - A requested address is **covered** when a source holds it, the requested range lies inside the prefetched
    range, and the source's topic filter is no narrower than the request's (`topicsSubsume`).
  - Covered addresses are answered from memory. The logs are filtered by address, block range and the request's
    topic filter, using go-ethereum's `filterLogs` rules (Nitro runs these): a filter longer than the log's
    topics never matches, `null` and `[]` are wildcards, and a list is an OR. The topic filter is computed exactly
    as viem computes it (`topicsOf`, copied from `viem/actions/public/getLogs.ts`). The logs are then decoded with
    viem's `parseEventLogs`, given the same `abi`, `args` and `strict` (default `false`) that `getLogs` passes it.
  - **Uncovered addresses fall back to a real `client.getLogs`** with the same params, restricted to those
    addresses. This is the case for a pool, token or staking pool launched earlier in the same range, a V2 launch
    made in the range, a DB read that failed while gathering, or a row another writer added meanwhile.
  - The merged answer is sorted by (blockNumber, logIndex), the node's order. Returned objects are fresh copies,
    so one section editing its logs cannot affect another.
  - Requests the cache cannot reason about go straight to `client.getLogs` unchanged: no address, an empty address
    list (which means "every address" to a node), a block tag instead of a bigint, or a `blockHash`.
- A source marked `optional` that fails is dropped (one warning). Its requests then reach the node as before. A
  failing non-optional source rejects `prefetch`, which fails the pass, exactly as a failed `getLogs` always has.
- `CHUNK_SIZE = 200`. The limit comes from the Etherscan fallback, not the node. When the node refuses a request,
  `etherscanRpc.ts` answers it with one Etherscan call per address, paced 350 ms apart, inside a single JSON-RPC
  request that viem waits 120 s for. 200 addresses take about 70 s, which leaves room for pagination and
  Etherscan's own rate-limit retries. Mainnet watches 43 addresses today, so this is a single request.
- `stats` counts prefetch requests, calls served from memory, and direct calls. The pass log line now reads
  `indexed up to block N (getLogs: 2 prefetched, 14 answered from them, 0 direct)`.

### 2. `src/passLogSources.ts`: what a pass reads

This module rebuilds the address lists each section builds, from the same tables with the same filters:

- static contracts: factory, FeeLocker (once it is cached per process), PlatformFeeRouterV2, NFT factory and
  marketplace, music factory, TokenLocker V1 and V2;
- V1 `launches` pools and tokens (`pool_address is not null`), and their `fee_locker_positions` staking pools;
- `nft_collections`, and `music_campaigns` sale and distributor addresses (only where configured);
- V2, only when `V2_ENABLED` is set and the range reaches the V2 start block: factory, hook and escrow, plus each
  V2 launch's staking pool, non-zero vault and token (from `supabaseV2Store.loadLaunches`).

Everything goes into **one unfiltered source**. A second, **optional** source covers the V4 PoolManager's `Swap`
events for our pool ids. It is topic-filtered and batched by `ID_BATCH` exactly as `ingest.ts` asks for it. The
PoolManager emits Swap for every V4 pool on the chain (695 logs in 500 blocks when measured), so it is never
fetched unfiltered. Making it optional keeps a V2-only failure inside `guardV2Pass`, as before.

Every DB read in the gathering is best effort. An error leaves those addresses out, and the fallback covers them.
**Correctness never depends on this list: a missing address costs one request, never a log.**

### 3. `src/indexer.ts` wiring

- The cache is created after `toBlock` is fixed, and `prefetch` runs before section 1.
- `client.getLogs(` became `getLogs(` in all 15 section calls. `getLogs` is typed as `typeof client.getLogs`, so the
  sections' types are unchanged.
- The V2 pass gets `{ ...client, getLogs }`, so it reads through the cache. Every other call (`getBlock`,
  `getTransaction`, `readContract`) goes to the client as before.
- Range sizing, `nextBlockSpan`/`MIN_BLOCK_SPAN`, the adaptive shrink on refusal, the fee-mode and V2 give-up
  rules, and the cursor update only after a successful pass are all untouched. A prefetch refusal is an ordinary
  pass failure, so the span halves exactly as before. One difference helps: a refusal can now only hit the logs
  before any write of the pass. Before, it could hit section 9 after sections 1-8 had written.
- The limiter values in `rpcTransport.ts` are unchanged, and the indexer uses no private RPC.

### Etherscan fallback with a combined request

When the node refuses the combined request (403/429), the limiter hands the whole body to `etherscanRpc.ts`.
With `topics: []`, `topicCombos` returns null, so each address is fetched once (paginated) with every log kept, and
the result is sorted by block and logIndex. A new test in `etherscanRpc.test.ts` covers this with 200 addresses:
200 calls and no topic params. That is the same number of Etherscan calls the old per-section requests made in
total (each address was in one section). They now happen inside one request, about 15 s for today's 43 addresses.
The PoolManager source sends `[Swap, [ids], null]`, which Etherscan answers with topic0/topic1 filters (8 ids or
fewer) or by fetching the PoolManager's logs and filtering locally (more than 8). That matches the old behaviour.

## Files

| File | Change |
|---|---|
| `indexer/src/lib/logCache.ts` | new: the cache, `topicsOf`, `topicsMatch`, `topicsSubsume`, `CHUNK_SIZE` |
| `indexer/src/lib/logCache.test.ts` | new: unit tests (added to `test:launch`) |
| `indexer/src/passLogSources.ts` | new: per-pass sources from config and DB |
| `indexer/src/indexer.ts` | prefetch at pass start; sections and the V2 pass read through the cache; stats in the log line |
| `indexer/src/lib/etherscanRpc.test.ts` | a combined 200-address, no-topic request through the fallback |
| `indexer/package.json` | `test:launch` also runs `logCache.test.ts` |
| `indexer/scripts/verify-log-cache.ts` | new: read-only mainnet equivalence check |

## Tests

`src/lib/logCache.test.ts` runs a real viem client on a mock node. The mock node is a custom transport that answers
`eth_getLogs` from fixture logs using go-ethereum's matching rules. Each case asserts that the cache's answer
`deepStrictEqual`s a direct `client.getLogs`, and counts the requests that reached the node.

- **Coverage:** a single source serves transfers, multiple events, a single-address string, raw logs (no event)
  and a sub-range, with 0 requests.
- **args:** an indexed-arg filter, an OR-list, a filter that matches nothing, and a one-topic `Transfer` (same
  selector, nothing indexed) with `args`, in strict and lenient mode.
- **strict:** an ERC-721 `Transfer` (4 topics) among ERC-20 `Transfer`s, with `strict` true and false.
- **events:** an `events` list that includes an event not in the ABI.
- **Fallback:** when only some addresses are covered, exactly those uncovered are requested and the merged answer
  is in chain order. With nothing covered, the original params pass through. A range outside the prefetch, an
  empty address list and no address all go direct.
- **Topic-filtered source:** the same ids, a subset and a narrower request are served. An id it never fetched,
  "every swap" and an unfiltered request go direct.
- **Chunking:** 5 addresses with chunk size 2 make 3 requests and one merged, ordered answer. Duplicate addresses
  are fetched once.
- **Failures:** a failing source rejects the prefetch. A failing optional source is dropped with one warning, its
  requests go direct, and the rest is still cached. A failing fallback rejects the call.
- **Isolation:** a caller mutating or reversing its result does not change later answers.
- **Helpers:** `topicsMatch` and `topicsSubsume` edge cases, including that trailing wildcards still demand that
  many topics.
- **Mutation check:** removing the topic filter, either sort, the address filter, the subsumption length rule, or
  the `strict` default each makes the suite fail.

Results:

```
npm run -s test:launch   ... pollBackoff: ok / rpcTransport: ok / etherscanRpc: ok / logCache tests passed   (exit 0)
npm run -s test:v2       ... ingest: all checks passed / lockerRows: ok / lockerMigration.sql: ok             (exit 0)
npx tsc --noEmit --target es2022 --module nodenext --moduleResolution nodenext --strict --skipLibCheck --types node \
  src/indexer.ts src/lib/logCache.ts src/passLogSources.ts src/lib/logCache.test.ts scripts/verify-log-cache.ts   (exit 0)
```

The indexer has no `tsconfig.json`, so the check above passes the compiler options explicitly.

## Mainnet equivalence (`scripts/verify-log-cache.ts`)

The check is read-only:

- Supabase is wrapped in a proxy that throws on `insert`/`upsert`/`update`/`delete`/`rpc`.
- The script refuses to start if `RPC_URL_ROBINHOOD` is set.
- Everything goes through `rpcTransport` on the public RPC. It was run with wider spacing
  (`RPC_MIN_INTERVAL_MS=1000 RPC_LOGS_INTERVAL_MS=4000`), which is gentler than the indexer. The limiter source
  is unchanged.
- A refusal pauses for 150 s and the step is redone, so both sides of each comparison come from the node.

For each range the script:

1. rebuilds every `getLogs` call of a pass the way `indexer.ts` and `ingest.ts` build them, from read-only selects;
2. asserts that the cache's answer deep-equals a direct `client.getLogs` for every call, twice:
   - **full**: the indexer's own prefetch;
   - **partial**: every other address and the PoolManager source left out, which exercises the fallback on real
     logs;
3. runs the whole V2 pass (`indexV2Range`) into two in-memory stores, one reading logs directly and one through the
   cache (via the same `{ ...client, getLogs }` spread), and asserts that the summaries and full store contents
   are identical.

```
latest V2 swap (block 84331979): 14 getLogs -> 2 (full prefetch), 10 (half the addresses left out)   V2 pass identical: 2 swaps, 2 candles, 2 graduation, 2 transfers
latest V1 swap (block 86572649): 14 getLogs -> 2 (full prefetch), 10 (half the addresses left out)   4 pool swaps, 4 transfers
latest V2 lock (block 86488959): 14 getLogs -> 2 (full prefetch), 10 (half the addresses left out)   1 TokenLockerV2 log, 1 transfer
latest unlock (block 86539430):  14 getLogs -> 2 (full prefetch), 10 (half the addresses left out)   1 TokenLockerV2 log, 1 transfer
latest V1 lock (block 52745362): 10 getLogs -> 1 (full prefetch), 6 (half the addresses left out)    1 V1 locker log, 2 staking, 5 transfers (before V2 start: no V2 calls)
chain head (86573711-86577711):  14 getLogs -> 2 (full prefetch), 10 (half the addresses left out)
ALL RANGES EQUAL
```

Each range is 4,001 blocks. Every section call was equal in both modes, and the V2 pass stores were identical in
every V2-era range.

**Measured call counts per pass on mainnet:** before, 14 `eth_getLogs` (plus 1 more while the FeeLocker address is
being read on the first pass after a restart). After, **2**: one unfiltered request for all 43 watched addresses,
and one topic-filtered PoolManager Swap request. Before the V2 start block it is 1. A V2 launch made inside the
range adds up to 3 direct requests in that one pass (its pool's swaps, its receivers and its token).

## Other RPC calls per pass (not changed)

- **`getBlockNumber`:** 1 per pass.
- **`getBlock`:** one per distinct block that holds a relevant event, cached per pass. V1 and V2 keep separate
  caches, so a block with both V1 and V2 events is read twice. Overlap is rare.
- **`getTransaction`:** one per V1 swap whose `SwapExecuted` does not match, and one per V2 swap (`txFrom`).
  Finding: in both V1-swap ranges, `SwapExecuted` returned 0 logs while the pools had 4-5 swaps. So today every V1
  swap goes through the `getTransaction` fallback for its wallet (`tx.from`), which suggests V1 swaps no longer
  route through PlatformFeeRouterV2 at `0x7BF8...5E22`. This is not caused by this change; it is worth a look
  separately.
- **`readContract`:**
  - the FeeLocker address, once per process;
  - fee-mode resolution, only on launch or retarget events;
  - V2 pricing per swap, only for non-ETH pairs (cached per block);
  - `resolveNftTokenImages`: one DB query only, with no RPC unless NFT tokens are pending (mainnet has no
    collections).
- **Scheduled jobs:** daily and hourly stats are DB-only. The fee claimer runs every 4 h and the logo backfill only
  when a logo is missing.

On mainnet a live pass covers about 150-250 blocks. At the rates measured (about 5 swaps per 4,000 blocks), most
passes hold no event, so they make `getBlockNumber` plus 2 `eth_getLogs` and nothing else. No non-getLogs call
dominates. The next lever after this change is `INDEXER_POLL_MS` (12 s), not RPC.

## Expected lag

- Pass duration drops from about 30-40 s to about 3-5 s: 2 `eth_getLogs` at most 2 s apart, plus latency and DB
  writes.
- Lag swings between about one pass duration (right after a checkpoint) and the 12 s poll pause plus two pass
  durations (just before the next one).
- That is about **5-22 s, typically 10-15 s (about 100-200 blocks)**, against 55-97 s (550-970 blocks) before.
  The floor is now set by `INDEXER_POLL_MS`.

## Risks and notes

1. **One request carries everything.** A pass's logs now come from one combined response instead of about 12
   smaller ones.
   - The public node accepted 43 addresses over 500, 5,000 and 50,000 blocks (15 and 39 logs).
   - A refusal fails the pass and halves the span, as before.
   - A persistent non-refusal failure of the combined request (none seen) would now stop V2 and V1 together. Before,
     a V2-only failure was given up on after 10 minutes. The V2 PoolManager source is optional for that reason. The
     V2 addresses in the main source were left there because an address-only query is the same kind of request V1
     already depended on.
2. **Etherscan fallback** returns the same logs, but one address at a time inside one request. That is about 15 s
   today, and about 70 s at a full 200-address chunk, within viem's 120 s timeout. It is slow but works.
   - Etherscan's local topic filter does not apply go-ethereum's "filter longer than the log's topics" rule. Only a
     log with fewer topics than its event signature could differ; none of our requests can produce one.
3. **Extra DB reads.** Gathering adds 3-4 Supabase selects per pass: launches, fee_locker_positions, collections,
   V2 launches. They are read-only and best effort.
4. **Shared DB writers.** If the other indexer (`hoodxchange`) adds a row between gathering and a section's own
   read, that address goes to the fallback. It costs one request, not a log.
5. **Cloudflare during verification.** My local IP was challenged twice (403 "Just a moment") while probing and
   verifying, which made about 2x the requests of a pass back-to-back. That is the script, not the indexer.
   Production runs from another IP and now sends far fewer `eth_getLogs`.
6. **Coverage of the real-data check.** NFT collections and music campaigns do not exist on mainnet, so those
   sections were only covered by the unit tests. The fallback path was checked on real logs through the "partial"
   mode, and on a launch made inside a range only through the unit tests.
7. **Deploy.** Not deployed. After deploying, the pass log line shows `getLogs: 2 prefetched, N answered from them,
   0 direct` on a normal pass. A non-zero `direct` should only appear in a pass that sees a new launch, or after
   a gather read failed (a `[logCache]` warning is logged).

## Review fixes (2026-10-12)

- **A1, V2 isolation restored.** `passLogSources` now returns three sources: the V1 watched contracts (required),
  the V2 contracts (factory, hook, escrow, V2 tokens, staking pools, vaults; `optional: true`), and the V2
  PoolManager swaps (optional, as before). A V2-only prefetch failure drops the V2 sources with a warning, the V2
  pass's own `getLogs` then go to the node inside `guardV2Pass`, and a persistent V2 failure is given up on there
  after 3 attempts and 10 minutes while V1 carries on, as before the cache. An address both passes read stays in the
  required V1 source only. That is 3 `eth_getLogs` per pass on mainnet (was 2). Test: `src/passLogSources.test.ts`
  (in `test:launch`) checks the split and runs it through a real cache against a node that refuses every request
  naming a V2 address: the prefetch resolves, V1 reads are served from memory, and V2 reads go to the node.
  `verify-log-cache.ts`'s "partial" mode now drops only the topic-filtered (PoolManager) sources and halves the
  others, so the V2 contracts source is still exercised.
- **A2, the span shrinks on limit and timeout errors.** New `isRpcLimitError` (`lib/pollBackoff.ts`) matches "more
  than", "too many results", "response size", "limit exceeded", "query returned more than", HTTP 413/504, viem's
  `TimeoutError` and "timed out"/"took too long" anywhere in the cause chain. The main loop halves the span on such a
  failure as on a refusal (floor `MIN_BLOCK_SPAN`, 100), but without the refusal's 1-minute minimum wait. It applies
  to any failed pass with such an error, not only a failed prefetch: a direct `getLogs` hitting the same limit
  needs the same cure. Unit tests in `pollBackoff.test.ts`.
- **A3, Etherscan fallback headroom.** `CHUNK_SIZE` is 50 (about 18 s of paced Etherscan calls per request, against
  viem's 120 s timeout). The limiter now passes the request's abort signal (viem's timeout) to the fallback, and
  `etherscanRpc` checks it before taking a pacing slot, after waiting for it, and passes it to `fetch`. A request
  that has timed out stops making Etherscan calls instead of using up the shared pacing slots for nothing. Tests in
  `etherscanRpc.test.ts`: no call after the abort, nothing sent when already aborted, and the limiter hands the
  signal over.

Verification:

```
npm run -s test:launch   ... passLogSources: ok / pollBackoff: ok / rpcTransport: ok / etherscanRpc: ok / logCache tests passed  (exit 0)
npm run -s test:v2       ... ingest: all checks passed / lockerRows: ok / lockerMigration.sql: ok                              (exit 0)
npx tsc --noEmit (same options as above, plus the new test and the touched lib files)                                          (exit 0)
RPC_MIN_INTERVAL_MS=1000 RPC_LOGS_INTERVAL_MS=4000 npx tsx scripts/verify-log-cache.ts 86591000:86595000 84329979:84333979
  head range:    14 getLogs -> 3 (full prefetch), 10 (partial); all calls equal; V2 pass identical
  V2 swap range: 14 getLogs -> 3 (full prefetch), 10 (partial); all calls equal; V2 pass identical (2 swaps)
  ALL RANGES EQUAL, no refusals
```
