# Position Engine — parked follow-ups

Date: 2026-09-19
Branch: `worktree-perp-position-engine`, merge-base `f9d9cc1`
Status: the engine merged with these known and deliberately deferred. None blocks merge; several block *going live*.

Every item below was raised by a review, adjudicated, and parked with a reason. This
file exists because the review workspace is scratch and gets deleted — the git
history keeps the code, this keeps the decisions.

## Blocks going live (not merge)

1. **The migration has never been applied anywhere.** No subagent was permitted to
   connect to the database. `indexer/migrations/2026-09-18-perp-position-engine.sql`
   is reviewed text, not executed SQL. Its first application is an integration test,
   not a deployment step — read the two verification queries' output before trusting
   the RLS posture.

2. **The repository/RPC seam has no automated coverage.** `repositories.test.ts`
   covers only `toDbAmount`/`fromDbAmount`. All nine `apply_perp_tick` parameter names
   and every jsonb field name were hand-matched against the SQL and agree, but the
   string-for-`numeric` coercion through PostgREST is unverified by anything that runs.

3. **No depth-staleness guard.** `effectiveMaxLeverage` evaluates against the latest
   sample even if every sample is weeks old. Harmless today — nothing calls it — but it
   must be resolved before the leverage-tier machinery is wired to anything, or a market
   could be granted 20x off stale depth data.

4. **`npm start` depends on a devDependency** (`tsx`), so a production install fails.
   No `.env.example` documents the four required variables: `SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY`, `PERP_FEEDS`, `PYTH_HERMES_URL`.

## Correctness nits, bounded and understood

5. **TS/SQL divergence on the partial-close notional leg, ≤1 wei.** `tick.ts` truncates
   with BigInt; the SQL divides in `numeric` and rounds half-away-from-zero on
   assignment to `numeric(78,0)`. For `N = 10,000,000,001, f = 5,224`: TS gives
   4,776,000,001, SQL gives 4,776,000,000. The *collateral* leg — the critical fix — is
   exact integer arithmetic on both sides. Fix with `trunc()` in the SQL.

6. **`coverShortfall` is tested but never called.** `tick.ts` reimplements its
   insurance-fund leg inline, equivalently. Two implementations of one rule will drift.
   Route the tick through it when Spec 2 adds ADL execution.

7. **`reviveParams`'s `num()` accepts a JSON `null` as `0`** (`Number(null)` is finite),
   so a null `driftGraceMs` silently means a zero grace period rather than failing loudly
   — the opposite of what the NaN fix was for.

8. **`perp_closes.shortfall_uncovered` has no `check (>= 0)`**, unlike
   `perp_revenue.amount`.

9. **The SQL funding loop increments `funding_owed` for positions the same tick then
   fully closes.** Harmless — the row is closed — but it writes an accrual nobody reads.

10. **A lost funding race is logged and dropped, not retried.** `main.ts` catches the
    `40001` and defers to the next price push. That is the correct fail-safe direction,
    but the SQL comment claims "standard client retry logic recognises the code" and
    this codebase has no such retry. Fix the comment or add the retry.

11. **Force-close rows hard-code `shortfallUncovered: 0n`** with no test. Provably safe
    today — force-closes are drawn from ladder survivors whose equity exceeds maintenance
    margin — but the invariant is unpinned.

## Test quality

12. **One test asserts `0n === 0n`.** `funding.test.ts`, "leaves the pro-rata truncation
    remainder with the insurance fund": the chosen book produces shares that divide
    exactly, so there is no remainder and the test would pass unchanged if the remainder
    were routed to revenue. This is the **fifth** test in this project that could not
    fail; the other four were caught and fixed. Give it a book whose pro-rata split
    leaves a genuine remainder.

13. **The purity guard is a tripwire, not a fence.** `purity.test.ts` matches only
    double-quoted static `from "..."` specifiers at the top level of `core/`. A
    single-quoted import, an `export … from`, a dynamic `import()`, or any future
    subdirectory would pass unnoticed.

14. **`subscribe` casts the Hermes stream** (`stream as unknown as PriceStream`), so a
    change in the SDK's stream shape would no longer be a compile error.

15. Unpinned edges, each correct by inspection: `mulDiv`/`mulDivUp` with a negative
    divisor (unreachable — every divisor in the branch is provably positive); the drift
    grace boundary at exactly `graceMs`; `selectForceCloses` when accumulated notional
    lands exactly on the excess; `coverShortfall` with a negative insurance balance;
    `validateOpen`'s fraction guard at `1n` and `0n`;
    `FORCE_CLOSE_CHARGES_PERFORMANCE_FEE = false`.

## Performance, when the book grows

16. **`adlScore` is recomputed O(n log n + 2n) per tick** — twice per position in
    `drift.ts` before ranking, then again inside every sort comparison. Irrelevant at
    current sizes, on a path that fires several times a second. Memoise to
    `{position, score}` before sorting when the short book grows.

17. **Two deleveraging orderings exist.** `drift.ts` returns profitable-then-losers;
    `shortfall.ts` returns profitable only. `deleveragingOrder` was extracted precisely
    so selection and displayed queue rank could not drift apart — but `coverShortfall`
    kept its own. Unify as part of item 6.

## Cosmetic

18. `maintenanceMargin` inlines `mulDivUp` rather than calling `applyBpsUp`.
19. `shortfallAmount` hand-rolls `-e` instead of using `absBig`.
20. `equity`/`maintenanceMargin` are each computed twice on the partial-close path,
    forced by the exported API surface.
21. `perp_markets.pyth_feed_id` exists and is never read — `main.ts` builds the feed map
    from the `PERP_FEEDS` env var, so there are two sources of truth.
22. `adlScore` returns `pnlPct × leverage` for winners and raw USD PnL for losers. Order
    within each group is correct and the groups never interleave, so nothing is wrong —
    but the return value has no single meaning, which will bite the first consumer that
    displays it.
23. Zero-amount funding rows are written; zero-amount revenue rows are filtered out with
    a comment explaining why. Inconsistent.
24. `process.exit(0)` in the signal handlers kills an in-flight `applyTick`. The
    transaction rolls back cleanly, but draining `inFlight` would be tidier.
