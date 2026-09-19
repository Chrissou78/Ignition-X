# Position Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the authoritative off-chain position engine for the perp venue — accounts, collateral, positions, netting, funding accrual, PnL, the liquidation ladder, the insurance fund and ADL — as a testable service that publishes net exposure per market for the execution layer to hedge.

**Architecture:** A pure core with impure edges. All financial logic lives in `engine/src/core/` as pure functions over plain data with no I/O, so every formula is unit-testable without a database or a network. Persistence (Supabase) and price ingestion (Pyth) sit at the edges in `engine/src/db/` and `engine/src/price/`, and a thin orchestration loop in `engine/src/service/` wires them together. Money is never a JavaScript number: all amounts are `bigint` at fixed scale.

**Tech Stack:** TypeScript 5.9 (ESM), Node 24, tsx, vitest, `@supabase/supabase-js` service-role client, `@pythnetwork/hermes-client`, hand-written SQL migrations.

## Global Constraints

- **No floating point in financial math.** Every monetary and price value is `bigint`. `number` is permitted only for basis-point config constants and array indices.
- **Fixed scales, declared once:** USD amounts 6dp (`USD = 1_000_000n`, matching USDC native), prices 8dp (`PRICE = 100_000_000n`), rates in basis points (`BPS = 10_000n`).
- **Rounding is directional, never incidental.** Amounts charged to a trader round up; amounts credited to a trader round down. The system never loses value to rounding.
- **ESM only.** `"type": "module"`, all relative imports carry a `.js` extension, matching `indexer/`.
- **Supabase, not Prisma.** `indexer/prisma/schema.prisma` is vestigial and is not a dependency. Follow `indexer/src/lib/supabase.ts` and `indexer/migrations/*.sql`.
- **RLS is explicit on every new table.** A table with RLS on and no SELECT policy returns zero rows silently rather than erroring — this has already cost this repo real debugging time (see `indexer/migrations/2026-09-02-lock-and-staking-read-grants.sql`). Perp tables are service-role-only and must state that in the migration.
- **Pure core files import nothing from `db/`, `price/` or `service/`.** This is the constraint that keeps the logic testable; Task 12 adds a test that enforces it.
- Spec reference: `docs/superpowers/specs/2026-09-18-perp-platform-design.md`.

### Out of scope for this plan

Hedge execution and DEX routing (Spec 2), fund deposits and fee distribution and the shadow ledger (Spec 3), all UI (Spec 4), moving `h` off 1 (Spec 5). This plan computes and exposes net exposure per market; it does not act on it.

---

## File Structure

```
engine/
  package.json                       Workspace manifest, vitest + tsx scripts
  tsconfig.json                      ESM, strict, NodeNext resolution
  vitest.config.ts                   Test runner config
  src/
    core/
      money.ts                       Fixed-point bigint arithmetic, scales, directional rounding
      types.ts                       Position, Market, BookState, Side — plain data, no behaviour
      position.ts                    PnL, equity, notional, maintenance margin, liquidation & bankruptcy price
      market.ts                      Depth sampling -> leverage tier, hysteresis, max position size
      book.ts                        Long/short OI, matched, net exposure, short-open cap
      funding.ts                     Borrow accrual, skew rate, pro-rata distribution, insurance overflow
      liquidation.ts                 The three-stage ladder, partial-close sizing, penalty split
      open.ts                        Every risk limit a new position must clear
      shortfall.ts                   Insurance fund waterfall, ADL ranking and selection
      drift.ts                       Net-short allowance, escalation, force-close selection, queue rank
      fees.ts                        Performance fee on winning closes
      config.ts                      All calibratable parameters in one place, per spec section 12
    db/
      client.ts                      Supabase service-role client
      repositories.ts                Typed reads/writes for every perp table
    price/
      pyth.ts                        Hermes subscription, confidence-band circuit breaker
    service/
      tick.ts                        Orchestration: price update -> accrue -> evaluate -> apply -> publish
      main.ts                        Entrypoint
  test/
    core/                            One test file per core module
    service/
      tick.test.ts                   Integration over the pure core with in-memory repositories
      purity.test.ts                 Asserts core/ imports nothing impure
indexer/migrations/
  2026-09-18-perp-position-engine.sql   Tables, indexes, RLS posture
```

---

### Task 1: Workspace and money primitives

Everything downstream does arithmetic. This task establishes how.

**Files:**
- Create: `engine/package.json`
- Create: `engine/tsconfig.json`
- Create: `engine/vitest.config.ts`
- Create: `engine/src/core/money.ts`
- Test: `engine/test/core/money.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces: `USD: bigint`, `PRICE: bigint`, `BPS: bigint`, `mulDiv(a, b, d): bigint`, `mulDivUp(a, b, d): bigint`, `applyBps(amount, bps): bigint`, `applyBpsUp(amount, bps): bigint`, `absBig(a): bigint`, `minBig(a, b): bigint`, `maxBig(a, b): bigint`

- [ ] **Step 1: Create the workspace manifest**

Create `engine/package.json`:

```json
{
  "name": "HoodXchange-engine",
  "version": "0.1.0",
  "type": "module",
  "private": true,
  "scripts": {
    "start": "tsx src/service/main.ts",
    "dev": "tsx watch src/service/main.ts",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@pythnetwork/hermes-client": "^2.0.0",
    "@supabase/supabase-js": "^2.110.3",
    "dotenv": "^16.6.1"
  },
  "devDependencies": {
    "tsx": "^4.23.1",
    "typescript": "^5.9.3",
    "vitest": "^3.2.4"
  }
}
```

Create `engine/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "test/**/*.ts"]
}
```

Create `engine/vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
```

- [ ] **Step 2: Install dependencies**

Run from the repo root:

```bash
cd engine && npm install
```

Expected: `node_modules` created, no peer-dependency errors. If `@pythnetwork/hermes-client` fails to resolve at this version, run `npm view @pythnetwork/hermes-client version` and pin the latest 2.x.

- [ ] **Step 3: Write the failing test**

Create `engine/test/core/money.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS, mulDiv, mulDivUp, applyBps, applyBpsUp, minBig, maxBig, absBig } from "../../src/core/money.js";

describe("scales", () => {
  it("declares USDC-native, price and bps scales", () => {
    expect(USD).toBe(1_000_000n);
    expect(PRICE).toBe(100_000_000n);
    expect(BPS).toBe(10_000n);
  });
});

describe("mulDiv", () => {
  it("computes a*b/d exactly when divisible", () => {
    expect(mulDiv(100n, 3n, 2n)).toBe(150n);
  });

  it("truncates toward zero for positive results", () => {
    expect(mulDiv(10n, 1n, 3n)).toBe(3n);
  });

  it("truncates toward zero for negative results, so rounding is symmetric", () => {
    expect(mulDiv(-10n, 1n, 3n)).toBe(-3n);
  });

  it("does not overflow on large intermediate products", () => {
    const big = 10n ** 30n;
    expect(mulDiv(big, big, big)).toBe(big);
  });

  it("throws on division by zero rather than returning a silent value", () => {
    expect(() => mulDiv(1n, 1n, 0n)).toThrow(/division by zero/i);
  });
});

describe("mulDivUp", () => {
  it("rounds a positive remainder away from zero", () => {
    expect(mulDivUp(10n, 1n, 3n)).toBe(4n);
  });

  it("is exact when divisible", () => {
    expect(mulDivUp(9n, 1n, 3n)).toBe(3n);
  });

  it("rounds a negative result away from zero too, so a charge is never softened by sign", () => {
    expect(mulDivUp(-10n, 1n, 3n)).toBe(-4n);
  });
});

describe("applyBps", () => {
  it("takes 5% of an amount, rounding down (credit to trader)", () => {
    expect(applyBps(1_000_000n, 500n)).toBe(50_000n);
  });

  it("rounds a credit down", () => {
    expect(applyBps(1n, 500n)).toBe(0n);
  });
});

describe("applyBpsUp", () => {
  it("rounds a charge up so the system never loses value to rounding", () => {
    expect(applyBpsUp(1n, 500n)).toBe(1n);
  });
});

describe("helpers", () => {
  it("minBig, maxBig and absBig operate on bigints", () => {
    expect(minBig(3n, 5n)).toBe(3n);
    expect(maxBig(3n, 5n)).toBe(5n);
    expect(absBig(-7n)).toBe(7n);
  });
});
```

- [ ] **Step 4: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/money.test.ts
```

Expected: FAIL — `Failed to resolve import "../../src/core/money.js"`.

- [ ] **Step 5: Write the implementation**

Create `engine/src/core/money.ts`:

```ts
// Fixed-point arithmetic for the position engine.
//
// There is no floating point anywhere below this line and there must not be
// one anywhere above it either. A perp book at 20x turns a 1-wei rounding
// slip into a real margin discrepancy within a day of accrual, and a float
// cannot represent 0.1 USDC exactly to begin with.
//
// Three scales, and only three:
//   USD   — 6dp, matching USDC's native decimals, for every monetary amount
//   PRICE — 8dp, for every price
//   BPS   — basis points, for every rate
//
// Rounding is DIRECTIONAL and deliberate. Anything charged to a trader rounds
// up (`mulDivUp`, `applyBpsUp`); anything credited to a trader rounds down
// (`mulDiv`, `applyBps`). Pick the wrong one and the system leaks value one
// wei at a time across millions of accruals.

export const USD = 1_000_000n;
export const PRICE = 100_000_000n;
export const BPS = 10_000n;

/** a*b/d, truncated toward zero. Symmetric for negatives, so PnL signs behave. */
export function mulDiv(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error("mulDiv: division by zero");
  return (a * b) / d;
}

/** a*b/d, rounded AWAY from zero. Use for anything a trader is charged. */
export function mulDivUp(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error("mulDivUp: division by zero");
  const product = a * b;
  const quotient = product / d;
  if (product % d === 0n) return quotient;
  // Away from zero, not toward positive infinity: a negative charge is still
  // a charge, and softening it by sign would be a silent discount.
  return product < 0n !== d < 0n ? quotient - 1n : quotient + 1n;
}

/** Rate applied to an amount, rounded down. Credits. */
export function applyBps(amount: bigint, bps: bigint): bigint {
  return mulDiv(amount, bps, BPS);
}

/** Rate applied to an amount, rounded up. Charges. */
export function applyBpsUp(amount: bigint, bps: bigint): bigint {
  return mulDivUp(amount, bps, BPS);
}

export function absBig(a: bigint): bigint {
  return a < 0n ? -a : a;
}

export function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}
```

- [ ] **Step 6: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/money.test.ts
```

Expected: PASS, 14 tests.

- [ ] **Step 7: Verify types compile**

```bash
cd engine && npm run typecheck
```

Expected: no output, exit 0.

- [ ] **Step 8: Commit**

```bash
git add engine/package.json engine/tsconfig.json engine/vitest.config.ts engine/src/core/money.ts engine/test/core/money.test.ts engine/package-lock.json
git commit -m "Engine workspace, and money that rounds in one direction on purpose"
```

---

### Task 2: Position math

Positions are denominated in USD notional plus an entry price — never in asset quantity. That choice removes an entire class of scale-mixing bug, and the execution layer converts to quantity at trade time.

**Files:**
- Create: `engine/src/core/types.ts`
- Create: `engine/src/core/position.ts`
- Test: `engine/test/core/position.test.ts`

**Interfaces:**
- Consumes: `money.ts` — `mulDiv`, `mulDivUp`, `applyBpsUp`, `BPS`
- Produces:
  - `type Side = "long" | "short"`
  - `interface Position { id: string; accountId: string; marketId: string; side: Side; collateral: bigint; notional: bigint; entryPrice: bigint; fundingOwed: bigint; openedAt: Date }`
  - `currentNotional(p: Position, mark: bigint): bigint`
  - `unrealisedPnl(p: Position, mark: bigint): bigint`
  - `equity(p: Position, mark: bigint): bigint`
  - `maintenanceMargin(p: Position, mark: bigint, mmBps: bigint): bigint`
  - `leverage(p: Position): bigint` (returns bps, so 20x is `200_000n`)
  - `liquidationPrice(p: Position, mmBps: bigint): bigint`
  - `bankruptcyPrice(p: Position): bigint`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/position.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS } from "../../src/core/money.js";
import type { Position } from "../../src/core/types.js";
import {
  currentNotional, unrealisedPnl, equity, maintenanceMargin,
  leverage, liquidationPrice, bankruptcyPrice,
} from "../../src/core/position.js";

// A 20x long: 500 USDC collateral, 10,000 USDC notional, entry at 100.
function longPos(over: Partial<Position> = {}): Position {
  return {
    id: "p1", accountId: "a1", marketId: "SOL",
    side: "long",
    collateral: 500n * USD,
    notional: 10_000n * USD,
    entryPrice: 100n * PRICE,
    fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
    ...over,
  };
}

const MM_BPS = 125n; // 1.25%

describe("currentNotional", () => {
  it("scales entry notional by the price ratio", () => {
    expect(currentNotional(longPos(), 110n * PRICE)).toBe(11_000n * USD);
  });

  it("is side-independent — it is position value, not exposure", () => {
    expect(currentNotional(longPos({ side: "short" }), 110n * PRICE)).toBe(11_000n * USD);
  });
});

describe("unrealisedPnl", () => {
  it("a long gains when the mark rises", () => {
    expect(unrealisedPnl(longPos(), 101n * PRICE)).toBe(100n * USD);
  });

  it("a long loses when the mark falls", () => {
    expect(unrealisedPnl(longPos(), 99n * PRICE)).toBe(-100n * USD);
  });

  it("a short gains when the mark falls", () => {
    expect(unrealisedPnl(longPos({ side: "short" }), 99n * PRICE)).toBe(100n * USD);
  });

  it("is zero at entry", () => {
    expect(unrealisedPnl(longPos(), 100n * PRICE)).toBe(0n);
  });
});

describe("equity", () => {
  it("is collateral plus PnL minus funding owed", () => {
    const p = longPos({ fundingOwed: 7n * USD });
    expect(equity(p, 101n * PRICE)).toBe(500n * USD + 100n * USD - 7n * USD);
  });

  it("goes negative once losses exceed collateral — this is the shortfall case", () => {
    expect(equity(longPos(), 94n * PRICE)).toBe(-100n * USD);
  });
});

describe("maintenanceMargin", () => {
  it("is a fraction of CURRENT notional, and rounds up", () => {
    // 1.25% of 11,000 = 137.5
    expect(maintenanceMargin(longPos(), 110n * PRICE, MM_BPS)).toBe(137_500_000n);
  });
});

describe("leverage", () => {
  it("returns bps, so 10,000/500 is 20x", () => {
    expect(leverage(longPos())).toBe(200_000n);
  });

  it("throws rather than dividing by zero on a fully-eroded position", () => {
    expect(() => leverage(longPos({ collateral: 0n }))).toThrow(/collateral/i);
  });
});

describe("liquidationPrice", () => {
  it("for a long, sits just under the price where equity meets maintenance", () => {
    const p = longPos();
    const liq = liquidationPrice(p, MM_BPS);
    // Equity at the liquidation price must be at or just below maintenance.
    expect(equity(p, liq)).toBeLessThanOrEqual(maintenanceMargin(p, liq, MM_BPS));
    // One price tick higher and the position is still alive.
    expect(equity(p, liq + PRICE / 100n)).toBeGreaterThan(
      maintenanceMargin(p, liq + PRICE / 100n, MM_BPS),
    );
  });

  it("for a 20x long is roughly a 3.75% adverse move, as the spec states", () => {
    const liq = liquidationPrice(longPos(), MM_BPS);
    expect(liq).toBeGreaterThan(9_600n * PRICE / 100n); // > 96.00
    expect(liq).toBeLessThan(9_640n * PRICE / 100n);    // < 96.40
  });

  it("for a short, sits above entry", () => {
    const p = longPos({ side: "short" });
    const liq = liquidationPrice(p, MM_BPS);
    expect(liq).toBeGreaterThan(p.entryPrice);
    expect(equity(p, liq)).toBeLessThanOrEqual(maintenanceMargin(p, liq, MM_BPS));
  });

  it("accounts for accrued funding, moving a long's liquidation price up", () => {
    const clean = liquidationPrice(longPos(), MM_BPS);
    const indebted = liquidationPrice(longPos({ fundingOwed: 50n * USD }), MM_BPS);
    expect(indebted).toBeGreaterThan(clean);
  });
});

describe("bankruptcyPrice", () => {
  it("is where equity reaches exactly zero, below the liquidation price for a long", () => {
    const p = longPos();
    const bankrupt = bankruptcyPrice(p);
    expect(bankrupt).toBeLessThan(liquidationPrice(p, MM_BPS));
    expect(equity(p, bankrupt)).toBeLessThanOrEqual(0n);
    expect(equity(p, bankrupt + PRICE / 100n)).toBeGreaterThan(0n);
  });

  it("is above the liquidation price for a short", () => {
    const p = longPos({ side: "short" });
    expect(bankruptcyPrice(p)).toBeGreaterThan(liquidationPrice(p, MM_BPS));
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/position.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/types.js`.

- [ ] **Step 3: Write the types**

Create `engine/src/core/types.ts`:

```ts
// Plain data shared across the core. No behaviour, no imports, no I/O.
//
// A position is denominated in USD NOTIONAL plus an ENTRY PRICE — never in
// asset quantity. Quantity would drag a third scale (18dp) through every
// formula for no benefit: the engine only ever needs position value and a
// price ratio, and the execution layer converts USD to quantity at the moment
// it actually trades. One fewer scale is one fewer class of bug.

export type Side = "long" | "short";

export interface Position {
  id: string;
  accountId: string;
  marketId: string;
  side: Side;
  /** USD 6dp. Isolated margin posted against this position alone. */
  collateral: bigint;
  /** USD 6dp, at entry. The principal the position was opened for. */
  notional: bigint;
  /** PRICE 8dp. */
  entryPrice: bigint;
  /** USD 6dp, signed. Positive means the trader owes funding. */
  fundingOwed: bigint;
  openedAt: Date;
}

export interface BookState {
  marketId: string;
  /** USD 6dp, sum of open long notional at current mark. */
  longOi: bigint;
  /** USD 6dp, sum of open short notional at current mark. */
  shortOi: bigint;
}
```

- [ ] **Step 4: Write the implementation**

Create `engine/src/core/position.ts`:

```ts
// Position arithmetic. Pure, side-aware, and the source of every number a
// trader sees on their position row.
import { BPS, mulDiv, mulDivUp } from "./money.js";
import type { Position } from "./types.js";

/**
 * Position VALUE at the current mark — not exposure, so it is side-independent.
 * Maintenance margin keys off this rather than entry notional because that is
 * what traders see on every other venue and will compare against.
 */
export function currentNotional(p: Position, mark: bigint): bigint {
  return mulDiv(p.notional, mark, p.entryPrice);
}

export function unrealisedPnl(p: Position, mark: bigint): bigint {
  const delta = p.side === "long" ? mark - p.entryPrice : p.entryPrice - mark;
  return mulDiv(p.notional, delta, p.entryPrice);
}

export function equity(p: Position, mark: bigint): bigint {
  return p.collateral + unrealisedPnl(p, mark) - p.fundingOwed;
}

export function maintenanceMargin(p: Position, mark: bigint, mmBps: bigint): bigint {
  return mulDivUp(currentNotional(p, mark), mmBps, BPS);
}

/** Leverage in bps: 20x is 200_000n. */
export function leverage(p: Position): bigint {
  if (p.collateral <= 0n) {
    throw new Error("leverage: position has no collateral");
  }
  return mulDiv(p.notional, BPS, p.collateral);
}

/**
 * The mark at which equity falls to maintenance margin.
 *
 * Closed form, derived by setting equity(m) = maintenanceMargin(m) and solving
 * for m. Both sides carry an m, which is why this is not simply
 * "entry minus the buffer".
 *
 *   long:  m = e·(N − c + f)·BPS / (N·(BPS − mm))
 *   short: m = e·(N + c − f)·BPS / (N·(BPS + mm))
 *
 * where e = entry price, N = entry notional, c = collateral, f = funding owed.
 *
 * Rounded UP for a long and DOWN for a short — in both cases toward entry, so
 * the engine liquidates a touch early rather than a touch late. At 20x the
 * whole buffer is 3.75%; erring late is how a rounding choice becomes a
 * shortfall.
 */
export function liquidationPrice(p: Position, mmBps: bigint): bigint {
  const solvent = p.notional - p.collateral + p.fundingOwed;
  if (p.side === "long") {
    return mulDivUp(p.entryPrice * BPS, solvent, p.notional * (BPS - mmBps));
  }
  const shortSolvent = p.notional + p.collateral - p.fundingOwed;
  return mulDiv(p.entryPrice * BPS, shortSolvent, p.notional * (BPS + mmBps));
}

/**
 * The mark at which equity reaches exactly zero. Closing worse than this
 * produces a shortfall that the insurance fund must cover (see shortfall.ts).
 */
export function bankruptcyPrice(p: Position): bigint {
  const solvent = p.notional - p.collateral + p.fundingOwed;
  if (p.side === "long") {
    return mulDivUp(p.entryPrice, solvent, p.notional);
  }
  return mulDiv(p.entryPrice, p.notional + p.collateral - p.fundingOwed, p.notional);
}
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/position.test.ts
```

Expected: PASS, 16 tests. If the "roughly 3.75%" assertion fails, do not loosen the bound — re-derive the closed form, because that number is the spec's stated risk budget at 20x.

- [ ] **Step 6: Commit**

```bash
git add engine/src/core/types.ts engine/src/core/position.ts engine/test/core/position.test.ts
git commit -m "Positions in USD notional and an entry price, so quantity never enters the math"
```

---

### Task 3: Market registry and liquidity-derived leverage

Max leverage is measured, not chosen. Max position size falls out of how far a forced liquidation may move the price.

**Files:**
- Create: `engine/src/core/config.ts`
- Create: `engine/src/core/market.ts`
- Test: `engine/test/core/market.test.ts`

**Interfaces:**
- Consumes: `money.ts` — `mulDiv`, `applyBps`, `BPS`
- Produces:
  - `interface MarketParams { mmBps: bigint; borrowRateBpsPerHour: bigint; maxSkewBps: bigint; skewSlope: bigint; skewEscalationFactor: bigint; liquidationPenaltyBps: bigint; performanceFeeBps: bigint; partialCloseTargetMultiple: bigint; warningMultiple: bigint; impactBps: bigint; depthHaircutBps: bigint; confidenceBreakerBps: bigint; netShortAllowanceBps: bigint; driftGraceMs: number }`
  - `DEFAULT_MARKET_PARAMS: MarketParams`
  - `interface DepthSample { depthUsd: bigint; at: Date }`
  - `interface Market { id: string; params: MarketParams; currentMaxLeverage: bigint | null }`
  - `haircutDepth(raw: bigint, haircutBps: bigint): bigint`
  - `tierForDepth(depthUsd: bigint): bigint | null`
  - `effectiveMaxLeverage(current: bigint | null, samples: DepthSample[], now: Date, haircutBps: bigint): bigint | null`
  - `maxPositionNotional(depthUsd: bigint, impactBps: bigint): bigint`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/market.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import { haircutDepth, tierForDepth, effectiveMaxLeverage, maxPositionNotional } from "../../src/core/market.js";
import type { DepthSample } from "../../src/core/market.js";

const M = (n: number) => BigInt(n) * 1_000_000n * USD;

function sample(depth: bigint, hoursAgo: number): DepthSample {
  return { depthUsd: depth, at: new Date(Date.parse("2026-09-18T12:00:00Z") - hoursAgo * 3_600_000) };
}
const NOW = new Date("2026-09-18T12:00:00Z");

describe("haircutDepth", () => {
  it("shrinks measured depth to model exit liquidity under stress", () => {
    expect(haircutDepth(M(10), 3_000n)).toBe(M(7));
  });
});

describe("tierForDepth", () => {
  it("gives 20x only at 5M depth or deeper", () => {
    expect(tierForDepth(M(5))).toBe(20n);
    expect(tierForDepth(M(6))).toBe(20n);
  });

  it("gives 10x between 1M and 5M", () => {
    expect(tierForDepth(M(1))).toBe(10n);
    expect(tierForDepth(M(4))).toBe(10n);
  });

  it("gives 5x between 250k and 1M", () => {
    expect(tierForDepth(250_000n * USD)).toBe(5n);
  });

  it("refuses to list a market thinner than 250k", () => {
    expect(tierForDepth(249_999n * USD)).toBeNull();
  });
});

describe("effectiveMaxLeverage", () => {
  it("upgrades only when the deeper reading held for a full 24h", () => {
    const sustained = [sample(M(6), 0), sample(M(6), 12), sample(M(6), 25)];
    expect(effectiveMaxLeverage(10n, sustained, NOW, 0n)).toBe(20n);
  });

  it("refuses an upgrade when depth dipped inside the window", () => {
    const spiky = [sample(M(6), 0), sample(M(2), 6), sample(M(6), 25)];
    expect(effectiveMaxLeverage(10n, spiky, NOW, 0n)).toBe(10n);
  });

  it("ignores a dip that falls outside the window entirely", () => {
    // The distinguishing case. Both tests above use the SAME value for the
    // 25h-ago sample, so neither can tell a correctly-bounded window from one
    // that leaks the first reading past the cutoff. Here the stale reading is
    // low: if it participates, the upgrade is wrongly refused.
    const stale = [sample(M(6), 0), sample(M(6), 12), sample(M(2), 25)];
    expect(effectiveMaxLeverage(10n, stale, NOW, 0n)).toBe(20n);
  });

  it("downgrades immediately on the latest reading, with no waiting period", () => {
    const dropped = [sample(M(2), 0), sample(M(6), 6), sample(M(6), 25)];
    expect(effectiveMaxLeverage(20n, dropped, NOW, 0n)).toBe(10n);
  });

  it("delists immediately when depth falls under the floor", () => {
    expect(effectiveMaxLeverage(10n, [sample(100_000n * USD, 0)], NOW, 0n)).toBeNull();
  });

  it("applies the stress haircut before tiering, so a 5M market at 30% haircut is not 20x", () => {
    expect(effectiveMaxLeverage(null, [sample(M(5), 0)], NOW, 3_000n)).toBe(10n);
  });

  it("returns the current tier unchanged when there are no samples at all", () => {
    expect(effectiveMaxLeverage(10n, [], NOW, 0n)).toBe(10n);
  });
});

describe("maxPositionNotional", () => {
  it("is the depth a permitted liquidation impact buys, not an arbitrary fraction", () => {
    // 0.5% of 5M depth-to-1% = 2.5M
    expect(maxPositionNotional(M(5), DEFAULT_MARKET_PARAMS.impactBps)).toBe(2_500_000n * USD);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/market.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/config.js`.

- [ ] **Step 3: Write the config module**

Create `engine/src/core/config.ts`:

```ts
// Every calibratable number in the engine, in one file.
//
// The design (spec section 12) deliberately fixes the MECHANISMS and leaves the
// NUMBERS open, because each of these should be set against backtested depth
// and volatility rather than chosen at the keyboard. They live together so a
// calibration pass is one file to read and one file to diff, and so nobody has
// to grep for a magic constant buried in a formula.
//
// Values below are the spec's worked examples and starting points. They are
// NOT validated for production.

export interface MarketParams {
  /** Maintenance margin, bps of current notional. Spec's 20x example uses 1.25%. */
  mmBps: bigint;
  /** Borrow rate per hour, bps of borrowed principal. The primary revenue line. */
  borrowRateBpsPerHour: bigint;
  /** Ceiling on the skew rate in either direction, bps per hour. */
  maxSkewBps: bigint;
  /** Skew sensitivity: bps of rate per full bps of book imbalance. */
  skewSlope: bigint;
  /** Multiplier applied to the short-side skew once net short exceeds the allowance. */
  skewEscalationFactor: bigint;
  /** Liquidation penalty, bps of the notional closed. */
  liquidationPenaltyBps: bigint;
  /** Performance fee on a winning close, bps of realised profit. 5% = 500. */
  performanceFeeBps: bigint;
  /** Partial close restores equity to this multiple of maintenance margin. */
  partialCloseTargetMultiple: bigint;
  /** Warning stage fires below this multiple of maintenance margin. */
  warningMultiple: bigint;
  /** Permitted liquidation price impact, bps. Drives max position size. */
  impactBps: bigint;
  /** Stress haircut applied to measured depth before tiering. */
  depthHaircutBps: bigint;
  /** Halt the market when Pyth's confidence band exceeds this fraction of price. */
  confidenceBreakerBps: bigint;
  /** Net-short allowance as a fraction of the insurance fund balance. */
  netShortAllowanceBps: bigint;
  /** How long net-short drift must persist before any position is force-closed. */
  driftGraceMs: number;
}

export const DEFAULT_MARKET_PARAMS: MarketParams = {
  mmBps: 125n,
  borrowRateBpsPerHour: 1n,
  maxSkewBps: 50n,
  skewSlope: 100n,
  skewEscalationFactor: 5n,
  liquidationPenaltyBps: 50n,
  performanceFeeBps: 500n,
  partialCloseTargetMultiple: 3n,
  warningMultiple: 2n,
  impactBps: 50n,
  depthHaircutBps: 3_000n,
  confidenceBreakerBps: 100n,
  netShortAllowanceBps: 2_000n,
  driftGraceMs: 10 * 60 * 1_000,
};

/**
 * Force-closing a short for imbalance still charges the performance fee on any
 * profit realised. The trader keeps 95% of a gain they did not choose to take,
 * and the alternative — waiving it — is expensive precisely because the
 * selection ranks the MOST profitable shorts first. Flip this one constant if
 * that trade-off is reconsidered.
 */
export const FORCE_CLOSE_CHARGES_PERFORMANCE_FEE = true;
```

- [ ] **Step 4: Write the market module**

Create `engine/src/core/market.ts`:

```ts
// Leverage is measured, not chosen.
import { BPS, applyBps, minBig, mulDiv } from "./money.js";
import type { MarketParams } from "./config.js";

export interface DepthSample {
  /** USD 6dp required to move the aggregated routable price by 1%. */
  depthUsd: bigint;
  at: Date;
}

export interface Market {
  id: string;
  params: MarketParams;
  /** null means the market is not listed at all. */
  currentMaxLeverage: bigint | null;
  /**
   * When funding was last accrued THROUGH. Funding is an hourly charge, but a
   * tick fires on every price push — several times a second. Without a marker
   * of its own the engine would re-accrue the same hour on every tick and turn
   * a 1bp rate into a confiscatory one.
   */
  lastFundingAt: Date;
}

const UPGRADE_WINDOW_MS = 24 * 60 * 60 * 1_000;

const USD_SCALE = 1_000_000n;
const TIERS: ReadonlyArray<{ minDepth: bigint; leverage: bigint }> = [
  { minDepth: 5_000_000n * USD_SCALE, leverage: 20n },
  { minDepth: 1_000_000n * USD_SCALE, leverage: 10n },
  { minDepth: 250_000n * USD_SCALE, leverage: 5n },
];

/**
 * Exit liquidity in a crowded move, not entry liquidity in a calm one. Opening
 * happens when the book is quiet; liquidating happens when everyone is hitting
 * the same side, and the depth that matters is the second one.
 */
export function haircutDepth(raw: bigint, haircutBps: bigint): bigint {
  return applyBps(raw, BPS - haircutBps);
}

export function tierForDepth(depthUsd: bigint): bigint | null {
  for (const tier of TIERS) {
    if (depthUsd >= tier.minDepth) return tier.leverage;
  }
  return null;
}

/**
 * Tier changes are deliberately asymmetric.
 *
 * An UPGRADE requires the deeper reading to have held across the whole 24h
 * window, so a single thick hour does not hand out 20x. A DOWNGRADE applies on
 * the latest reading with no waiting period — but note that the caller applies
 * a downgrade to NEW positions only. Retroactively tightening margin on an open
 * position liquidates a trader for something they did not do.
 */
export function effectiveMaxLeverage(
  current: bigint | null,
  samples: DepthSample[],
  now: Date,
  haircutBps: bigint,
): bigint | null {
  if (samples.length === 0) return current;

  const sorted = [...samples].sort((a, b) => b.at.getTime() - a.at.getTime());
  const latest = sorted[0]!;
  const candidate = tierForDepth(haircutDepth(latest.depthUsd, haircutBps));

  if (candidate === null) return null;
  if (current === null || candidate <= current) return candidate;

  // Upgrade path: every sample INSIDE the window must already support the new
  // tier. The break comes before the fold, so a reading older than the cutoff
  // never participates — a dip from two days ago must not block an upgrade the
  // last 24h has earned. `worst` seeds from the latest reading so that a book
  // whose samples are all stale still evaluates against something.
  const cutoff = now.getTime() - UPGRADE_WINDOW_MS;
  let worst = latest.depthUsd;
  for (const s of sorted) {
    if (s.at.getTime() <= cutoff) break;
    worst = minBig(worst, s.depthUsd);
  }
  const sustained = tierForDepth(haircutDepth(worst, haircutBps));
  if (sustained === null) return current;
  return sustained >= candidate ? candidate : current;
}

/**
 * Max single position size, derived rather than picked.
 *
 * The binding constraint is that force-liquidating the position must not move
 * the price by more than a fraction of its own maintenance buffer — otherwise
 * the liquidation causes the very shortfall it exists to prevent. With depth D
 * measured to 1% and a permitted impact I:
 *
 *   max notional = I × D
 */
export function maxPositionNotional(depthUsd: bigint, impactBps: bigint): bigint {
  // Divisor is 100, not BPS. D is measured as depth-to-ONE-PERCENT, so an
  // impact expressed in basis points converts to a multiple of D by /100, not
  // /10000. Using BPS here understates the cap by 100x.
  return mulDiv(depthUsd, impactBps, 100n);
}
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/market.test.ts
```

Expected: PASS, 12 tests.

- [ ] **Step 6: Commit**

```bash
git add engine/src/core/config.ts engine/src/core/market.ts engine/test/core/market.test.ts
git commit -m "Leverage tiers measured from depth, and a max size derived from liquidation impact"
```

---

### Task 4: Book netting and the short-open cap

The invariant that makes the whole venue capital-efficient: matched longs and shorts pay each other, and only the residual is the fund's problem.

**Files:**
- Create: `engine/src/core/book.ts`
- Test: `engine/test/core/book.test.ts`

**Interfaces:**
- Consumes: `types.ts` — `BookState`, `Position`; `position.ts` — `currentNotional`; `money.ts` — `minBig`
- Produces:
  - `buildBook(marketId: string, positions: Position[], mark: bigint): BookState`
  - `matchedOi(b: BookState): bigint`
  - `netExposure(b: BookState): bigint` (signed; positive = net long)
  - `canOpenShort(b: BookState, size: bigint): boolean`
  - `shortCapacity(b: BookState): bigint`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/book.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import type { Position, BookState } from "../../src/core/types.js";
import { buildBook, matchedOi, netExposure, canOpenShort, shortCapacity } from "../../src/core/book.js";

function pos(side: "long" | "short", notionalUsd: bigint, id: string): Position {
  return {
    id, accountId: "a", marketId: "SOL", side,
    collateral: notionalUsd / 20n,
    notional: notionalUsd,
    entryPrice: 100n * PRICE,
    fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
  };
}

const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });

describe("buildBook", () => {
  it("sums long and short open interest at the CURRENT mark, not at entry", () => {
    const b = buildBook("SOL", [pos("long", 1_000n * USD, "1"), pos("short", 400n * USD, "2")], 110n * PRICE);
    expect(b.longOi).toBe(1_100n * USD);
    expect(b.shortOi).toBe(440n * USD);
  });

  it("ignores positions belonging to other markets", () => {
    const other = { ...pos("long", 999n * USD, "x"), marketId: "ETH" };
    const b = buildBook("SOL", [pos("long", 1_000n * USD, "1"), other], 100n * PRICE);
    expect(b.longOi).toBe(1_000n * USD);
  });

  it("is empty on both sides when there are no positions", () => {
    expect(buildBook("SOL", [], 100n * PRICE)).toEqual({ marketId: "SOL", longOi: 0n, shortOi: 0n });
  });
});

describe("matchedOi", () => {
  it("is the smaller side — the portion that needs no capital at all", () => {
    expect(matchedOi(book(1_000_000n * USD, 700_000n * USD))).toBe(700_000n * USD);
  });

  it("is zero when one side is empty", () => {
    expect(matchedOi(book(1_000_000n * USD, 0n))).toBe(0n);
  });
});

describe("netExposure", () => {
  it("is the residual the fund actually has to hedge", () => {
    expect(netExposure(book(1_000_000n * USD, 700_000n * USD))).toBe(300_000n * USD);
  });

  it("is signed, and goes negative when the book has drifted net short", () => {
    expect(netExposure(book(200_000n * USD, 500_000n * USD))).toBe(-300_000n * USD);
  });
});

describe("shortCapacity", () => {
  it("is how much short can still be opened before the cap binds", () => {
    expect(shortCapacity(book(1_000n * USD, 700n * USD))).toBe(300n * USD);
  });

  it("is zero, never negative, once the book has drifted net short", () => {
    expect(shortCapacity(book(200n * USD, 500n * USD))).toBe(0n);
  });
});

describe("canOpenShort", () => {
  it("allows a short that stays within open long interest", () => {
    expect(canOpenShort(book(1_000n * USD, 700n * USD), 300n * USD)).toBe(true);
  });

  it("refuses a short that would take short OI past long OI", () => {
    expect(canOpenShort(book(1_000n * USD, 700n * USD), 301n * USD)).toBe(false);
  });

  it("refuses any short at all when there is no long interest to match", () => {
    expect(canOpenShort(book(0n, 0n), 1n)).toBe(false);
  });

  it("refuses a short while the book has already drifted net short", () => {
    expect(canOpenShort(book(200n * USD, 500n * USD), 1n)).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/book.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/book.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/core/book.ts`:

```ts
// Internalisation. The central economic fact of the venue lives in this file.
//
// Longs and shorts on the same asset offset each other: with 1,000,000 of long
// and 700,000 of short open, 700,000 is MATCHED — those traders pay each other
// and the platform deploys no capital against them. Only the 300,000 residual
// is hedged with real spot.
//
// Borrow interest, meanwhile, is charged on GROSS borrowed notional. Charging
// on gross while deploying against net is the spread the business runs on.
import { minBig } from "./money.js";
import { currentNotional } from "./position.js";
import type { BookState, Position } from "./types.js";

export function buildBook(marketId: string, positions: Position[], mark: bigint): BookState {
  let longOi = 0n;
  let shortOi = 0n;
  for (const p of positions) {
    if (p.marketId !== marketId) continue;
    const value = currentNotional(p, mark);
    if (p.side === "long") longOi += value;
    else shortOi += value;
  }
  return { marketId, longOi, shortOi };
}

/** The portion of the book that costs the fund nothing. */
export function matchedOi(b: BookState): bigint {
  return minBig(b.longOi, b.shortOi);
}

/** Signed. Positive is net long (hedgeable with spot); negative is net short (not). */
export function netExposure(b: BookState): bigint {
  return b.longOi - b.shortOi;
}

/**
 * How much more short can be opened.
 *
 * Shorts may only open up to open long interest, so the book can never be
 * OPENED into a net-short state. It can still DRIFT into one when longs close
 * or are liquidated — that case is drift.ts's problem, not this cap's.
 */
export function shortCapacity(b: BookState): bigint {
  const room = b.longOi - b.shortOi;
  return room > 0n ? room : 0n;
}

export function canOpenShort(b: BookState, size: bigint): boolean {
  return size > 0n && size <= shortCapacity(b);
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/book.test.ts
```

Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add engine/src/core/book.ts engine/test/core/book.test.ts
git commit -m "Internalisation: match longs against shorts, hedge only the residual"
```

---

### Task 5: Funding accrual

Two components with different destinations. Borrow is revenue; skew is a transfer between traders that the platform takes nothing from.

**Files:**
- Create: `engine/src/core/funding.ts`
- Test: `engine/test/core/funding.test.ts`

**Interfaces:**
- Consumes: `money.ts`, `types.ts`, `book.ts` — `netExposure`; `position.ts` — `currentNotional`
- Produces:
  - `borrowedPrincipal(p: Position): bigint`
  - `borrowCharge(p: Position, rateBpsPerHour: bigint, hours: bigint): bigint`
  - `skewRateBps(b: BookState, slope: bigint, maxSkew: bigint, escalated: boolean, escalationFactor: bigint): bigint`
  - `interface FundingRound { perPosition: Map<string, bigint>; toInsuranceFund: bigint; totalBorrowRevenue: bigint }`
  - `accrueFunding(positions: Position[], b: BookState, mark: bigint, params: MarketParams, hours: bigint, escalated: boolean): FundingRound`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/funding.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position, BookState } from "../../src/core/types.js";
import { borrowedPrincipal, borrowCharge, skewRateBps, accrueFunding } from "../../src/core/funding.js";

function pos(side: "long" | "short", notionalUsd: bigint, collateralUsd: bigint, id: string): Position {
  return {
    id, accountId: "a" + id, marketId: "SOL", side,
    collateral: collateralUsd, notional: notionalUsd,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
  };
}
const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });
const MARK = 100n * PRICE;

describe("borrowedPrincipal", () => {
  it("is notional minus the collateral the trader actually posted", () => {
    expect(borrowedPrincipal(pos("long", 10_000n * USD, 500n * USD, "1"))).toBe(9_500n * USD);
  });

  it("is zero, not negative, on an over-collateralised position", () => {
    expect(borrowedPrincipal(pos("long", 1_000n * USD, 5_000n * USD, "1"))).toBe(0n);
  });
});

describe("borrowCharge", () => {
  it("charges the hourly rate on borrowed principal only", () => {
    // 1 bp of 9,500 = 0.95 USDC per hour
    expect(borrowCharge(pos("long", 10_000n * USD, 500n * USD, "1"), 1n, 1n)).toBe(950_000n);
  });

  it("scales linearly with elapsed hours", () => {
    expect(borrowCharge(pos("long", 10_000n * USD, 500n * USD, "1"), 1n, 24n)).toBe(22_800_000n);
  });

  it("rounds a charge up, never down", () => {
    expect(borrowCharge(pos("long", 3n, 0n, "1"), 1n, 1n)).toBe(1n);
  });
});

describe("skewRateBps", () => {
  it("is zero on a perfectly balanced book", () => {
    expect(skewRateBps(book(1_000n * USD, 1_000n * USD), 100n, 50n, false, 5n)).toBe(0n);
  });

  it("is positive when the book is net long, so longs pay", () => {
    expect(skewRateBps(book(1_000n * USD, 0n), 100n, 50n, false, 5n)).toBeGreaterThan(0n);
  });

  it("is negative when the book is net short, so shorts pay", () => {
    expect(skewRateBps(book(0n, 1_000n * USD), 100n, 50n, false, 5n)).toBeLessThan(0n);
  });

  it("is clamped to the configured ceiling", () => {
    expect(skewRateBps(book(1_000n * USD, 0n), 100_000n, 50n, false, 5n)).toBe(50n);
  });

  it("escalates the short-side rate past the drift allowance", () => {
    const normal = skewRateBps(book(0n, 1_000n * USD), 10n, 500n, false, 5n);
    const escalated = skewRateBps(book(0n, 1_000n * USD), 10n, 500n, true, 5n);
    expect(escalated).toBeLessThan(normal);
  });

  it("is zero on an empty book rather than dividing by zero", () => {
    expect(skewRateBps(book(0n, 0n), 100n, 50n, false, 5n)).toBe(0n);
  });
});

describe("accrueFunding", () => {
  const params = { ...DEFAULT_MARKET_PARAMS, borrowRateBpsPerHour: 1n, skewSlope: 100n, maxSkewBps: 50n };

  it("charges borrow to both sides and books it as revenue", () => {
    const ps = [pos("long", 10_000n * USD, 500n * USD, "1"), pos("short", 10_000n * USD, 500n * USD, "2")];
    const r = accrueFunding(ps, book(10_000n * USD, 10_000n * USD), MARK, params, 1n, false);
    expect(r.totalBorrowRevenue).toBe(1_900_000n); // 0.95 each
    expect(r.perPosition.get("1")).toBe(950_000n);
    expect(r.perPosition.get("2")).toBe(950_000n);
  });

  it("transfers skew from the heavy side to the light side, and the platform takes none of it", () => {
    const ps = [pos("long", 20_000n * USD, 1_000n * USD, "1"), pos("short", 10_000n * USD, 500n * USD, "2")];
    const r = accrueFunding(ps, book(20_000n * USD, 10_000n * USD), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);
    const longOwes = r.perPosition.get("1")!;
    const shortOwes = r.perPosition.get("2")!;
    expect(longOwes).toBeGreaterThan(0n);
    expect(shortOwes).toBeLessThan(0n);
    // Everything the long pays reaches the short or the insurance fund; nothing is revenue.
    expect(longOwes + shortOwes).toBe(r.toInsuranceFund);
    expect(r.totalBorrowRevenue).toBe(0n);
  });

  it("routes skew to the insurance fund when the light side is empty", () => {
    // A 100% long book is exactly when the skew most needs to bite, and exactly
    // when there is no counterparty to receive it.
    const ps = [pos("long", 20_000n * USD, 1_000n * USD, "1")];
    const r = accrueFunding(ps, book(20_000n * USD, 0n), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);
    expect(r.perPosition.get("1")).toBeGreaterThan(0n);
    expect(r.toInsuranceFund).toBe(r.perPosition.get("1"));
  });

  it("distributes the skew credit pro-rata by notional across the light side", () => {
    const ps = [
      pos("long", 30_000n * USD, 1_500n * USD, "1"),
      pos("short", 10_000n * USD, 500n * USD, "2"),
      pos("short", 5_000n * USD, 250n * USD, "3"),
    ];
    const r = accrueFunding(ps, book(30_000n * USD, 15_000n * USD), MARK, { ...params, borrowRateBpsPerHour: 0n }, 1n, false);
    const two = -r.perPosition.get("2")!;
    const three = -r.perPosition.get("3")!;
    expect(two).toBeGreaterThan(three);
    expect(two).toBeLessThanOrEqual(three * 2n + 1n);
  });

  it("accrues nothing at all when no time has elapsed", () => {
    const ps = [pos("long", 10_000n * USD, 500n * USD, "1")];
    const r = accrueFunding(ps, book(10_000n * USD, 0n), MARK, params, 0n, false);
    expect(r.perPosition.get("1") ?? 0n).toBe(0n);
    expect(r.totalBorrowRevenue).toBe(0n);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/funding.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/funding.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/core/funding.ts`:

```ts
// Funding, in two components with two different destinations.
//
//   BORROW — charged on borrowed principal, both sides, platform revenue.
//            Matched positions deploy no capital, so this is a spread rather
//            than a pass-through cost. That is intentional and is the primary
//            revenue line.
//
//   SKEW   — the heavy side pays, the light side receives, pro-rata on
//            notional. THE PLATFORM TAKES NOTHING FROM THIS LINE. It is not
//            revenue; it is the steering mechanism that pulls the book toward
//            balance and shrinks the capital the fund must deploy.
//
// The awkward case the spec did not cover: a 100% long book has no light side
// to receive the skew, which is exactly when the skew most needs to bite.
// Dropping it would remove the incentive at the worst moment, and paying it to
// the platform would quietly turn a steering mechanism into revenue. So
// unmatched skew goes to the INSURANCE FUND, which is non-distributable — the
// incentive survives and the platform still takes nothing.
import { BPS, applyBpsUp, maxBig, mulDiv } from "./money.js";
import type { MarketParams } from "./config.js";
import { netExposure } from "./book.js";
import { currentNotional } from "./position.js";
import type { BookState, Position } from "./types.js";

export interface FundingRound {
  /** Position id -> signed USD. Positive means the trader owes. */
  perPosition: Map<string, bigint>;
  /** Skew with no counterparty to receive it. Non-distributable. */
  toInsuranceFund: bigint;
  /** Borrow interest collected this round. Revenue. */
  totalBorrowRevenue: bigint;
}

export function borrowedPrincipal(p: Position): bigint {
  return maxBig(0n, p.notional - p.collateral);
}

export function borrowCharge(p: Position, rateBpsPerHour: bigint, hours: bigint): bigint {
  if (hours <= 0n) return 0n;
  return applyBpsUp(borrowedPrincipal(p) * hours, rateBpsPerHour);
}

/**
 * Signed skew rate in bps per hour. Positive means longs pay shorts.
 *
 * Proportional to the book's imbalance so a nearly-flat book is nearly free,
 * clamped so it can never become confiscatory, and multiplied by an escalation
 * factor on the short side once net-short drift is past its allowance.
 */
export function skewRateBps(
  b: BookState,
  slope: bigint,
  maxSkew: bigint,
  escalated: boolean,
  escalationFactor: bigint,
): bigint {
  const total = b.longOi + b.shortOi;
  if (total === 0n) return 0n;

  const imbalanceBps = mulDiv(netExposure(b), BPS, total);
  let rate = mulDiv(imbalanceBps, slope, BPS);

  if (escalated && rate < 0n) rate *= escalationFactor;

  if (rate > maxSkew) return maxSkew;
  const floor = escalated ? -maxSkew * escalationFactor : -maxSkew;
  if (rate < floor) return floor;
  return rate;
}

export function accrueFunding(
  positions: Position[],
  b: BookState,
  mark: bigint,
  params: MarketParams,
  hours: bigint,
  escalated: boolean,
): FundingRound {
  const perPosition = new Map<string, bigint>();
  let totalBorrowRevenue = 0n;
  let toInsuranceFund = 0n;

  if (hours <= 0n) return { perPosition, toInsuranceFund, totalBorrowRevenue };

  const inMarket = positions.filter((p) => p.marketId === b.marketId);

  for (const p of inMarket) {
    const charge = borrowCharge(p, params.borrowRateBpsPerHour, hours);
    totalBorrowRevenue += charge;
    perPosition.set(p.id, charge);
  }

  const rate = skewRateBps(b, params.skewSlope, params.maxSkewBps, escalated, params.skewEscalationFactor);
  if (rate === 0n) return { perPosition, toInsuranceFund, totalBorrowRevenue };

  const payingSide = rate > 0n ? "long" : "short";
  const magnitude = rate > 0n ? rate : -rate;

  let collected = 0n;
  for (const p of inMarket) {
    if (p.side !== payingSide) continue;
    const owed = applyBpsUp(currentNotional(p, mark) * hours, magnitude);
    collected += owed;
    perPosition.set(p.id, (perPosition.get(p.id) ?? 0n) + owed);
  }
  if (collected === 0n) return { perPosition, toInsuranceFund, totalBorrowRevenue };

  const receivers = inMarket.filter((p) => p.side !== payingSide);
  const receiverOi = receivers.reduce((sum, p) => sum + currentNotional(p, mark), 0n);

  if (receiverOi === 0n) {
    // No light side. The incentive still has to bite, so it goes to the
    // insurance fund rather than being dropped or booked as revenue.
    return { perPosition, toInsuranceFund: collected, totalBorrowRevenue };
  }

  let distributed = 0n;
  for (const p of receivers) {
    const share = mulDiv(collected, currentNotional(p, mark), receiverOi);
    distributed += share;
    perPosition.set(p.id, (perPosition.get(p.id) ?? 0n) - share);
  }

  // Pro-rata truncation leaves a few wei behind. It cannot stay unassigned or
  // the round stops balancing, and it must not become revenue.
  toInsuranceFund = collected - distributed;

  return { perPosition, toInsuranceFund, totalBorrowRevenue };
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/funding.test.ts
```

Expected: PASS, 16 tests. The "platform takes none of it" assertion is the important one — if it fails, the skew has leaked into revenue.

- [ ] **Step 5: Commit**

```bash
git add engine/src/core/funding.ts engine/test/core/funding.test.ts
git commit -m "Funding in two parts: borrow is revenue, skew is a transfer that steers the book"
```

---

### Task 6: The liquidation ladder

Three stages, evaluated on every price update. The partial-close sizing is a closed form, not a loop.

**Files:**
- Create: `engine/src/core/liquidation.ts`
- Test: `engine/test/core/liquidation.test.ts`

**Interfaces:**
- Consumes: `money.ts`, `types.ts`, `config.ts`, `position.ts` — `equity`, `maintenanceMargin`, `currentNotional`
- Produces:
  - `type LadderAction = { kind: "none" } | { kind: "partial"; closeFractionBps: bigint; penalty: bigint } | { kind: "full"; penalty: bigint }`
  - `partialCloseFractionBps(p: Position, mark: bigint, params: MarketParams): bigint`
  - `evaluateLadder(p: Position, mark: bigint, params: MarketParams): LadderAction`
  - `splitPenalty(penalty: bigint): { toInsuranceFund: bigint; toRevenue: bigint }`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/liquidation.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position } from "../../src/core/types.js";
import { currentNotional, equity, maintenanceMargin } from "../../src/core/position.js";
import { evaluateLadder, partialCloseFractionBps, splitPenalty } from "../../src/core/liquidation.js";

const params = DEFAULT_MARKET_PARAMS;

function longPos(over: Partial<Position> = {}): Position {
  return {
    id: "p1", accountId: "a1", marketId: "SOL", side: "long",
    collateral: 500n * USD, notional: 10_000n * USD,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
    ...over,
  };
}

describe("evaluateLadder", () => {
  it("does nothing while the position is comfortably healthy", () => {
    expect(evaluateLadder(longPos(), 100n * PRICE, params).kind).toBe("none");
  });

  it("partially closes once equity falls below the warning multiple", () => {
    // Find a mark between maintenance and 2x maintenance.
    const p = longPos();
    const mark = 9_680n * PRICE / 100n; // 96.80
    const eq = equity(p, mark);
    const mm = maintenanceMargin(p, mark, params.mmBps);
    expect(eq).toBeGreaterThan(mm);
    expect(eq).toBeLessThan(mm * params.warningMultiple);
    expect(evaluateLadder(p, mark, params).kind).toBe("partial");
  });

  it("fully liquidates once equity reaches maintenance margin", () => {
    const action = evaluateLadder(longPos(), 9_600n * PRICE / 100n, params);
    expect(action.kind).toBe("full");
  });

  it("fully liquidates rather than partially when the position is already underwater", () => {
    expect(evaluateLadder(longPos(), 90n * PRICE, params).kind).toBe("full");
  });

  it("charges the penalty only on the closed portion of a partial", () => {
    const p = longPos();
    const mark = 9_680n * PRICE / 100n;
    const action = evaluateLadder(p, mark, params);
    if (action.kind !== "partial") throw new Error("expected partial");
    expect(action.closeFractionBps).toBeGreaterThan(0n);
    expect(action.closeFractionBps).toBeLessThan(BPS);
    expect(action.penalty).toBeLessThan(
      (10_000n * USD * params.liquidationPenaltyBps) / BPS,
    );
  });

  it("charges the full penalty on a full liquidation", () => {
    const action = evaluateLadder(longPos(), 9_600n * PRICE / 100n, params);
    if (action.kind !== "full") throw new Error("expected full");
    expect(action.penalty).toBeGreaterThan(0n);
  });

  it("treats a short symmetrically, firing on an upward move", () => {
    const p = longPos({ side: "short" });
    expect(evaluateLadder(p, 100n * PRICE, params).kind).toBe("none");
    expect(evaluateLadder(p, 105n * PRICE, params).kind).toBe("full");
  });
});

describe("partialCloseFractionBps", () => {
  it("closes enough that the position is no longer in the warning band", () => {
    const p = longPos();
    const mark = 9_680n * PRICE / 100n;
    const f = partialCloseFractionBps(p, mark, params);

    expect(f).toBeGreaterThan(0n);
    expect(f).toBeLessThan(BPS);

    // Reconstruct the position as it stands after the close and re-run the
    // ladder on it. Returning "none" is the whole point of a partial close —
    // asserting that directly beats asserting an inequality about the maths.
    const closedNotional = (currentNotional(p, mark) * f) / BPS;
    const penalty = (closedNotional * params.liquidationPenaltyBps) / BPS;
    const after: Position = {
      ...p,
      notional: p.notional - (p.notional * f) / BPS,
      collateral: p.collateral - penalty,
    };
    expect(evaluateLadder(after, mark, params).kind).toBe("none");
  });

  it("returns the full book when no partial close can restore health", () => {
    // Penalty large enough that closing never helps -> caller must escalate.
    const harsh = { ...params, liquidationPenaltyBps: 5_000n };
    const f = partialCloseFractionBps(longPos(), 9_650n * PRICE / 100n, harsh);
    expect(f).toBe(BPS);
  });
});

describe("splitPenalty", () => {
  it("halves the penalty between the insurance fund and revenue", () => {
    expect(splitPenalty(100n * USD)).toEqual({ toInsuranceFund: 50n * USD, toRevenue: 50n * USD });
  });

  it("gives an odd wei to the insurance fund rather than to revenue", () => {
    expect(splitPenalty(3n)).toEqual({ toInsuranceFund: 2n, toRevenue: 1n });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/liquidation.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/liquidation.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/core/liquidation.ts`:

```ts
// The three-stage ladder, evaluated on every price push rather than on a timer.
//
// At 20x the initial margin is 5% of notional and maintenance is 1.25%, so the
// whole buffer is a ~3.75% adverse move. Majors cover that in minutes, which is
// why the warning stage exists at all: deleveraging a position back to health
// is far better for both the trader and the book than closing it out.
import { BPS, applyBps, applyBpsUp, mulDiv } from "./money.js";
import type { MarketParams } from "./config.js";
import { currentNotional, equity, maintenanceMargin } from "./position.js";
import type { Position } from "./types.js";

export type LadderAction =
  | { kind: "none" }
  | { kind: "partial"; closeFractionBps: bigint; penalty: bigint }
  | { kind: "full"; penalty: bigint };

/**
 * What fraction of the position must close to restore health.
 *
 * Closing converts unrealised PnL to realised, so total equity is unchanged
 * except for the penalty, while maintenance margin falls in proportion to the
 * notional closed. Setting post-close equity equal to the target multiple of
 * post-close maintenance and solving for the fraction f:
 *
 *     E − f·P  =  T · M · (1 − f)
 *     f        =  (T·M − E) / (T·M − P)
 *
 * where E = equity, M = maintenance margin, P = penalty on a full close and
 * T = the target multiple. When T·M <= P no fraction helps — the penalty eats
 * the position faster than closing repairs it — and the caller must escalate to
 * a full liquidation instead. That is returned as BPS (100%).
 */
export function partialCloseFractionBps(p: Position, mark: bigint, params: MarketParams): bigint {
  const e = equity(p, mark);
  const m = maintenanceMargin(p, mark, params.mmBps);
  const target = m * params.partialCloseTargetMultiple;
  const fullPenalty = applyBpsUp(currentNotional(p, mark), params.liquidationPenaltyBps);

  const denominator = target - fullPenalty;
  if (denominator <= 0n) return BPS;

  const numerator = target - e;
  if (numerator <= 0n) return 0n;

  const f = mulDiv(numerator, BPS, denominator);
  return f >= BPS ? BPS : f;
}

export function evaluateLadder(p: Position, mark: bigint, params: MarketParams): LadderAction {
  const e = equity(p, mark);
  const m = maintenanceMargin(p, mark, params.mmBps);

  if (e <= m) {
    return { kind: "full", penalty: applyBpsUp(currentNotional(p, mark), params.liquidationPenaltyBps) };
  }

  if (e >= m * params.warningMultiple) return { kind: "none" };

  const f = partialCloseFractionBps(p, mark, params);
  if (f >= BPS) {
    return { kind: "full", penalty: applyBpsUp(currentNotional(p, mark), params.liquidationPenaltyBps) };
  }

  const closedNotional = mulDiv(currentNotional(p, mark), f, BPS);
  return { kind: "partial", closeFractionBps: f, penalty: applyBpsUp(closedNotional, params.liquidationPenaltyBps) };
}

/**
 * Half the penalty builds the insurance fund, half is revenue. The insurance
 * fund is accounted separately and is NOT distributable — it is not part of
 * fund equity and it is not part of the 50/50 split.
 *
 * An odd wei goes to the insurance fund. That is the conservative direction and
 * keeps the split from being a slow leak toward revenue.
 */
export function splitPenalty(penalty: bigint): { toInsuranceFund: bigint; toRevenue: bigint } {
  const toRevenue = applyBps(penalty, 5_000n);
  return { toInsuranceFund: penalty - toRevenue, toRevenue };
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/liquidation.test.ts
```

Expected: PASS, 11 tests.

- [ ] **Step 5: Commit**

```bash
git add engine/src/core/liquidation.ts engine/test/core/liquidation.test.ts
git commit -m "Liquidation ladder: warn and deleverage before closing out"
```

---

### Task 7: Shortfall waterfall and ADL ranking

What happens when a close lands worse than the bankruptcy price and the matched counterparty's profit has no source.

**Files:**
- Create: `engine/src/core/shortfall.ts`
- Test: `engine/test/core/shortfall.test.ts`

**Interfaces:**
- Consumes: `money.ts`, `types.ts`, `position.ts` — `equity`, `unrealisedPnl`, `leverage`
- Produces:
  - `shortfallAmount(p: Position, closePrice: bigint): bigint`
  - `adlScore(p: Position, mark: bigint): bigint`
  - `rankForAdl(positions: Position[], mark: bigint): Position[]`
  - `interface Waterfall { fromInsuranceFund: bigint; remaining: bigint; adlQueue: Position[] }`
  - `coverShortfall(shortfall: bigint, insuranceBalance: bigint, counterparties: Position[], mark: bigint): Waterfall`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/shortfall.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import type { Position } from "../../src/core/types.js";
import { shortfallAmount, adlScore, rankForAdl, coverShortfall } from "../../src/core/shortfall.js";

function pos(over: Partial<Position> & { id: string }): Position {
  return {
    accountId: "a", marketId: "SOL", side: "long",
    collateral: 500n * USD, notional: 10_000n * USD,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
    ...over,
  };
}

describe("shortfallAmount", () => {
  it("is zero when the close lands above the bankruptcy price", () => {
    expect(shortfallAmount(pos({ id: "1" }), 96n * PRICE)).toBe(0n);
  });

  it("is the negative equity when the close gaps through bankruptcy", () => {
    // 500 collateral on 10,000 notional: bankruptcy is at 95.
    expect(shortfallAmount(pos({ id: "1" }), 94n * PRICE)).toBe(100n * USD);
  });

  it("is symmetric for a short gapping upward", () => {
    expect(shortfallAmount(pos({ id: "1", side: "short" }), 106n * PRICE)).toBe(100n * USD);
  });
});

describe("adlScore", () => {
  it("ranks a more profitable position ahead of a less profitable one at equal leverage", () => {
    const rich = pos({ id: "rich" });
    const poor = pos({ id: "poor" });
    expect(adlScore(rich, 120n * PRICE)).toBeGreaterThan(adlScore(poor, 105n * PRICE));
  });

  it("ranks a more leveraged position ahead at equal profit percentage", () => {
    const levered = pos({ id: "l", collateral: 500n * USD, notional: 10_000n * USD });
    const modest = pos({ id: "m", collateral: 2_000n * USD, notional: 10_000n * USD });
    expect(adlScore(levered, 110n * PRICE)).toBeGreaterThan(adlScore(modest, 110n * PRICE));
  });

  it("is zero or below for a losing position, which should never be deleveraged first", () => {
    expect(adlScore(pos({ id: "1" }), 98n * PRICE)).toBeLessThanOrEqual(0n);
  });
});

describe("rankForAdl", () => {
  it("returns positions most-profitable-and-most-levered first", () => {
    const a = pos({ id: "a", collateral: 500n * USD });
    const b = pos({ id: "b", collateral: 5_000n * USD });
    expect(rankForAdl([b, a], 120n * PRICE).map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("is stable and does not mutate its input", () => {
    const input = [pos({ id: "a" }), pos({ id: "b" })];
    const copy = [...input];
    rankForAdl(input, 120n * PRICE);
    expect(input).toEqual(copy);
  });
});

describe("coverShortfall", () => {
  it("takes the whole shortfall from the insurance fund when it can", () => {
    const w = coverShortfall(100n * USD, 1_000n * USD, [], 100n * PRICE);
    expect(w.fromInsuranceFund).toBe(100n * USD);
    expect(w.remaining).toBe(0n);
    expect(w.adlQueue).toEqual([]);
  });

  it("drains the fund and queues ADL for the rest", () => {
    const cps = [pos({ id: "a" }), pos({ id: "b", collateral: 5_000n * USD })];
    const w = coverShortfall(500n * USD, 200n * USD, cps, 120n * PRICE);
    expect(w.fromInsuranceFund).toBe(200n * USD);
    expect(w.remaining).toBe(300n * USD);
    expect(w.adlQueue.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("does nothing when there is no shortfall", () => {
    const w = coverShortfall(0n, 1_000n * USD, [pos({ id: "a" })], 100n * PRICE);
    expect(w.fromInsuranceFund).toBe(0n);
    expect(w.adlQueue).toEqual([]);
  });

  it("queues only profitable counterparties, since a loser has nothing to give back", () => {
    const w = coverShortfall(500n * USD, 0n, [pos({ id: "losing" })], 98n * PRICE);
    expect(w.adlQueue).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/shortfall.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/shortfall.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/core/shortfall.ts`:

```ts
// What happens when a liquidation lands worse than the bankruptcy price.
//
// Internalisation is what makes this necessary. A matched long and short pay
// each other, so when the long's loss exceeds the collateral it posted, the
// short's profit has no source. Something has to make the difference: first the
// insurance fund, and when that is exhausted, auto-deleveraging against the
// counterparties who are furthest ahead.
import { BPS, minBig, mulDiv } from "./money.js";
import { equity, leverage, unrealisedPnl } from "./position.js";
import type { Position } from "./types.js";

/** How far past zero equity the close landed. Zero when the close was clean. */
export function shortfallAmount(p: Position, closePrice: bigint): bigint {
  const e = equity(p, closePrice);
  return e < 0n ? -e : 0n;
}

/**
 * ADL ranking score: profit percentage times leverage.
 *
 * The same shape every major venue uses, and for the same reason — the traders
 * who benefited most from the move, with the least of their own capital at
 * risk, are the ones asked to give some of it back. A losing position scores at
 * or below zero and is never deleveraged.
 */
export function adlScore(p: Position, mark: bigint): bigint {
  if (p.collateral <= 0n) return 0n;
  const pnl = unrealisedPnl(p, mark);
  if (pnl <= 0n) return pnl;
  const pnlPctBps = mulDiv(pnl, BPS, p.collateral);
  return mulDiv(pnlPctBps, leverage(p), BPS);
}

export function rankForAdl(positions: Position[], mark: bigint): Position[] {
  return [...positions].sort((a, b) => {
    const diff = adlScore(b, mark) - adlScore(a, mark);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });
}

export interface Waterfall {
  fromInsuranceFund: bigint;
  /** Still uncovered after the fund is drained. Must be met by ADL. */
  remaining: bigint;
  /** Counterparties in the order they would be deleveraged. */
  adlQueue: Position[];
}

export function coverShortfall(
  shortfall: bigint,
  insuranceBalance: bigint,
  counterparties: Position[],
  mark: bigint,
): Waterfall {
  if (shortfall <= 0n) {
    return { fromInsuranceFund: 0n, remaining: 0n, adlQueue: [] };
  }

  const fromInsuranceFund = minBig(shortfall, insuranceBalance > 0n ? insuranceBalance : 0n);
  const remaining = shortfall - fromInsuranceFund;
  if (remaining === 0n) {
    return { fromInsuranceFund, remaining: 0n, adlQueue: [] };
  }

  const profitable = counterparties.filter((p) => adlScore(p, mark) > 0n);
  return { fromInsuranceFund, remaining, adlQueue: rankForAdl(profitable, mark) };
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/shortfall.test.ts
```

Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add engine/src/core/shortfall.ts engine/test/core/shortfall.test.ts
git commit -m "Shortfall waterfall: insurance fund first, then deleverage whoever is furthest ahead"
```

---

### Task 8: Net-short drift control

The hole in the short cap. Shorts cannot open past long interest, but longs leaving can still strand them.

**Files:**
- Create: `engine/src/core/drift.ts`
- Test: `engine/test/core/drift.test.ts`

**Interfaces:**
- Consumes: `money.ts`, `types.ts`, `config.ts`, `book.ts` — `netExposure`; `shortfall.ts` — `rankForAdl`, `adlScore`; `position.ts` — `currentNotional`
- Produces:
  - `netShortAllowance(insuranceBalance: bigint, allowanceBps: bigint): bigint`
  - `driftExcess(b: BookState, allowance: bigint): bigint`
  - `type DriftState = { kind: "within" } | { kind: "escalating"; excess: bigint; since: Date } | { kind: "reducing"; excess: bigint; since: Date }`
  - `assessDrift(b: BookState, allowance: bigint, since: Date | null, now: Date, graceMs: number): DriftState`
  - `selectForceCloses(shorts: Position[], excess: bigint, mark: bigint): Position[]`
  - `queueRank(shorts: Position[], mark: bigint): Map<string, number>`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/drift.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import type { Position, BookState } from "../../src/core/types.js";
import { netShortAllowance, driftExcess, assessDrift, selectForceCloses, queueRank } from "../../src/core/drift.js";

const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });

function short(id: string, notional: bigint, collateral: bigint): Position {
  return {
    id, accountId: "a" + id, marketId: "SOL", side: "short",
    collateral, notional, entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
  };
}

const T0 = new Date("2026-09-18T12:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const GRACE = 10 * 60 * 1_000;

describe("netShortAllowance", () => {
  it("is a fraction of the insurance fund, so the buffer sizes the risk", () => {
    expect(netShortAllowance(1_000_000n * USD, 2_000n)).toBe(200_000n * USD);
  });

  it("is zero when the insurance fund is empty", () => {
    expect(netShortAllowance(0n, 2_000n)).toBe(0n);
  });
});

describe("driftExcess", () => {
  it("is zero while the book is net long", () => {
    expect(driftExcess(book(1_000n * USD, 500n * USD), 100n * USD)).toBe(0n);
  });

  it("is zero while net short stays inside the allowance", () => {
    expect(driftExcess(book(500n * USD, 550n * USD), 100n * USD)).toBe(0n);
  });

  it("is the amount past the allowance once drift exceeds it", () => {
    expect(driftExcess(book(500n * USD, 700n * USD), 100n * USD)).toBe(100n * USD);
  });
});

describe("assessDrift", () => {
  it("reports 'within' when there is no excess, clearing any timer", () => {
    expect(assessDrift(book(1_000n * USD, 500n * USD), 100n * USD, T0, later(GRACE * 2), GRACE))
      .toEqual({ kind: "within" });
  });

  it("escalates funding first rather than closing anyone immediately", () => {
    const s = assessDrift(book(500n * USD, 700n * USD), 100n * USD, null, T0, GRACE);
    expect(s.kind).toBe("escalating");
  });

  it("still only escalates while inside the grace period", () => {
    const s = assessDrift(book(500n * USD, 700n * USD), 100n * USD, T0, later(GRACE - 1), GRACE);
    expect(s.kind).toBe("escalating");
  });

  it("moves to reducing only once drift has persisted past the grace period", () => {
    const s = assessDrift(book(500n * USD, 700n * USD), 100n * USD, T0, later(GRACE + 1), GRACE);
    expect(s.kind).toBe("reducing");
    if (s.kind === "reducing") expect(s.excess).toBe(100n * USD);
  });
});

describe("selectForceCloses", () => {
  it("reduces only as far as needed to get back inside the allowance", () => {
    const shorts = [
      short("a", 300n * USD, 15n * USD),
      short("b", 300n * USD, 150n * USD),
      short("c", 300n * USD, 300n * USD),
    ];
    const picked = selectForceCloses(shorts, 250n * USD, 90n * PRICE);
    expect(picked.length).toBe(1);
  });

  it("picks the most profitable and most levered shorts first", () => {
    const shorts = [
      short("modest", 300n * USD, 300n * USD),
      short("levered", 300n * USD, 15n * USD),
    ];
    expect(selectForceCloses(shorts, 100n * USD, 90n * PRICE)[0]!.id).toBe("levered");
  });

  it("selects nothing when there is no excess", () => {
    expect(selectForceCloses([short("a", 300n * USD, 15n * USD)], 0n, 90n * PRICE)).toEqual([]);
  });

  it("falls back to closing losing shorts when profitable ones cannot cover the excess", () => {
    const shorts = [short("losing", 300n * USD, 300n * USD)];
    expect(selectForceCloses(shorts, 1_000n * USD, 110n * PRICE).map((p) => p.id)).toEqual(["losing"]);
  });
});

describe("queueRank", () => {
  it("gives every short its visible position in the deleveraging queue, 1-indexed", () => {
    const shorts = [short("modest", 300n * USD, 300n * USD), short("levered", 300n * USD, 15n * USD)];
    const ranks = queueRank(shorts, 90n * PRICE);
    expect(ranks.get("levered")).toBe(1);
    expect(ranks.get("modest")).toBe(2);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/drift.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/drift.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/core/drift.ts`:

```ts
// Net-short drift: the hole the short-open cap does not close.
//
// Shorts may only OPEN up to open long interest, so the book cannot be opened
// into a net-short state. But longs closing or being liquidated leaves short
// interest unmatched, and there is no way to hedge a net short — the platform
// cannot hold negative spot. This is the exact shape of a crash.
//
// Handling is ordered so that force-closing someone is the last resort, not the
// first response:
//
//   1. Escalating skew funding — shorts pay steeply, longs are paid to come in.
//   2. New shorts already refused by the standing cap in book.ts.
//   3. Force-close beyond the allowance, and only after drift has PERSISTED.
//
// A force-closed short did nothing wrong. It exits at fair oracle mark with no
// liquidation penalty, ranked the way ADL ranks, and every short can see its
// queue position in the UI before any of this happens.
import { applyBps } from "./money.js";
import { netExposure } from "./book.js";
import { currentNotional } from "./position.js";
import { adlScore, rankForAdl } from "./shortfall.js";
import type { BookState, Position } from "./types.js";

/** Unhedged net-short the platform will carry, sized against the insurance fund. */
export function netShortAllowance(insuranceBalance: bigint, allowanceBps: bigint): bigint {
  if (insuranceBalance <= 0n) return 0n;
  return applyBps(insuranceBalance, allowanceBps);
}

/** How far net short exposure has gone past what the allowance tolerates. */
export function driftExcess(b: BookState, allowance: bigint): bigint {
  const net = netExposure(b);
  if (net >= 0n) return 0n;
  const netShort = -net;
  return netShort > allowance ? netShort - allowance : 0n;
}

export type DriftState =
  | { kind: "within" }
  | { kind: "escalating"; excess: bigint; since: Date }
  | { kind: "reducing"; excess: bigint; since: Date };

export function assessDrift(
  b: BookState,
  allowance: bigint,
  since: Date | null,
  now: Date,
  graceMs: number,
): DriftState {
  const excess = driftExcess(b, allowance);
  if (excess === 0n) return { kind: "within" };

  const start = since ?? now;
  if (now.getTime() - start.getTime() > graceMs) {
    return { kind: "reducing", excess, since: start };
  }
  return { kind: "escalating", excess, since: start };
}

/**
 * Which shorts to force-close, and no more than necessary.
 *
 * Ranked the way ADL ranks — most profitable and most levered first — and
 * stopping the moment the accumulated notional covers the excess. Profitable
 * positions are taken first; if they cannot cover it, losing shorts follow,
 * because the alternative is carrying unhedgeable exposure the insurance fund
 * cannot back.
 */
/**
 * Profitable shorts first in ADL order, then the rest.
 *
 * Shared by the selection and the displayed queue rank deliberately. If these
 * two ever computed the order separately and drifted apart, the rank a trader
 * sees in the UI would stop predicting who actually gets closed — which is the
 * one promise the visible queue makes.
 */
function deleveragingOrder(shorts: Position[], mark: bigint): Position[] {
  const profitable = shorts.filter((p) => adlScore(p, mark) > 0n);
  const rest = shorts.filter((p) => adlScore(p, mark) <= 0n);
  return [...rankForAdl(profitable, mark), ...rankForAdl(rest, mark)];
}

export function selectForceCloses(shorts: Position[], excess: bigint, mark: bigint): Position[] {
  if (excess <= 0n) return [];

  const ordered = deleveragingOrder(shorts, mark);

  const picked: Position[] = [];
  let covered = 0n;
  for (const p of ordered) {
    if (covered >= excess) break;
    picked.push(p);
    covered += currentNotional(p, mark);
  }
  return picked;
}

/** 1-indexed queue position, shown on every short so the risk is visible in advance. */
export function queueRank(shorts: Position[], mark: bigint): Map<string, number> {
  return new Map(deleveragingOrder(shorts, mark).map((p, i) => [p.id, i + 1]));
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/drift.test.ts
```

Expected: PASS, 14 tests.

- [ ] **Step 5: Commit**

```bash
git add engine/src/core/drift.ts engine/test/core/drift.test.ts
git commit -m "Net-short drift: escalate funding first, force-close last, and show the queue"
```

---

### Task 9: Performance fee on close

**Files:**
- Create: `engine/src/core/fees.ts`
- Test: `engine/test/core/fees.test.ts`

**Interfaces:**
- Consumes: `money.ts`, `types.ts`, `config.ts`, `position.ts` — `unrealisedPnl`
- Produces:
  - `type CloseReason = "trader" | "liquidation" | "force_close" | "adl"`
  - `interface CloseOutcome { realisedPnl: bigint; performanceFee: bigint; netToTrader: bigint }`
  - `closePosition(p: Position, closePrice: bigint, fractionBps: bigint, reason: CloseReason, params: MarketParams): CloseOutcome`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/fees.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE, BPS } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position } from "../../src/core/types.js";
import { closePosition } from "../../src/core/fees.js";

const params = DEFAULT_MARKET_PARAMS;

function longPos(over: Partial<Position> = {}): Position {
  return {
    id: "p1", accountId: "a1", marketId: "SOL", side: "long",
    collateral: 500n * USD, notional: 10_000n * USD,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T00:00:00Z"),
    ...over,
  };
}

describe("closePosition", () => {
  it("charges 5% of profit on a winning close", () => {
    const out = closePosition(longPos(), 110n * PRICE, BPS, "trader", params);
    expect(out.realisedPnl).toBe(1_000n * USD);
    expect(out.performanceFee).toBe(50n * USD);
    expect(out.netToTrader).toBe(950n * USD);
  });

  it("charges nothing on a losing close, and does not offset it against anything", () => {
    const out = closePosition(longPos(), 90n * PRICE, BPS, "trader", params);
    expect(out.realisedPnl).toBe(-1_000n * USD);
    expect(out.performanceFee).toBe(0n);
    expect(out.netToTrader).toBe(-1_000n * USD);
  });

  it("charges nothing on a flat close", () => {
    const out = closePosition(longPos(), 100n * PRICE, BPS, "trader", params);
    expect(out.performanceFee).toBe(0n);
  });

  it("prorates realised PnL and the fee across a partial close", () => {
    const out = closePosition(longPos(), 110n * PRICE, 5_000n, "trader", params);
    expect(out.realisedPnl).toBe(500n * USD);
    expect(out.performanceFee).toBe(25n * USD);
  });

  it("rounds the fee up, so the system never loses value to rounding", () => {
    const out = closePosition(longPos({ notional: 1n, entryPrice: 100n * PRICE }), 300n * PRICE, BPS, "trader", params);
    expect(out.realisedPnl).toBe(2n);
    expect(out.performanceFee).toBe(1n);
  });

  it("still charges the fee on a force-closed winning short, per the documented decision", () => {
    const p = longPos({ side: "short" });
    const out = closePosition(p, 90n * PRICE, BPS, "force_close", params);
    expect(out.realisedPnl).toBe(1_000n * USD);
    expect(out.performanceFee).toBe(50n * USD);
  });

  it("charges the fee on an ADL close too, since the profit is real", () => {
    const out = closePosition(longPos(), 110n * PRICE, BPS, "adl", params);
    expect(out.performanceFee).toBe(50n * USD);
  });

  it("rejects a fraction outside 0..BPS rather than silently clamping", () => {
    expect(() => closePosition(longPos(), 110n * PRICE, BPS + 1n, "trader", params)).toThrow(/fraction/i);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/fees.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/fees.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/core/fees.ts`:

```ts
// The performance fee, charged per position on each winning close.
//
// Losses do NOT offset. A trader who makes 1,000 and loses 900 pays 50 on a net
// 100 — an effective 50% rate on their actual result. That is a deliberate
// choice recorded in the spec, and it is the line most likely to generate
// complaints, so the UI shows the fee on every close rather than netting it
// away quietly.
import { BPS, applyBpsUp, mulDiv } from "./money.js";
import { FORCE_CLOSE_CHARGES_PERFORMANCE_FEE, type MarketParams } from "./config.js";
import { unrealisedPnl } from "./position.js";
import type { Position } from "./types.js";

export type CloseReason = "trader" | "liquidation" | "force_close" | "adl";

export interface CloseOutcome {
  realisedPnl: bigint;
  performanceFee: bigint;
  /** Realised PnL after the fee. Negative on a loss. */
  netToTrader: bigint;
}

export function closePosition(
  p: Position,
  closePrice: bigint,
  fractionBps: bigint,
  reason: CloseReason,
  params: MarketParams,
): CloseOutcome {
  if (fractionBps <= 0n || fractionBps > BPS) {
    throw new Error(`closePosition: fraction ${fractionBps} outside 1..${BPS}`);
  }

  const realisedPnl = mulDiv(unrealisedPnl(p, closePrice), fractionBps, BPS);

  const feeApplies =
    realisedPnl > 0n && (reason !== "force_close" || FORCE_CLOSE_CHARGES_PERFORMANCE_FEE);

  const performanceFee = feeApplies ? applyBpsUp(realisedPnl, params.performanceFeeBps) : 0n;

  return { realisedPnl, performanceFee, netToTrader: realisedPnl - performanceFee };
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/fees.test.ts
```

Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add engine/src/core/fees.ts engine/test/core/fees.test.ts
git commit -m "Performance fee on winning closes, with losses deliberately not offsetting"
```

---

### Task 10: Schema and repositories

**Files:**
- Create: `indexer/migrations/2026-09-18-perp-position-engine.sql`
- Create: `engine/src/db/client.ts`
- Create: `engine/src/db/repositories.ts`
- Test: `engine/test/db/repositories.test.ts`

**Interfaces:**
- Consumes: `types.ts`, `market.ts`
- Produces:
  - `serviceClient(): SupabaseClient`
  - `interface PerpRepositories { loadOpenPositions(marketId: string): Promise<Position[]>; loadMarket(marketId: string): Promise<Market | null>; loadDepthSamples(marketId: string, since: Date): Promise<DepthSample[]>; insuranceBalance(): Promise<bigint>; applyTick(t: TickEffects): Promise<void> }`
  - `interface RevenueBySource { borrow: bigint; performanceFee: bigint; penaltyShare: bigint }`
  - `interface TickEffects { marketId: string; fundingByPosition: Map<string, bigint>; insuranceDelta: bigint; revenueBySource: RevenueBySource; closes: ClosedPosition[]; netExposure: bigint; driftSince: Date | null; fundingThrough: Date; at: Date }`
  - `interface ClosedPosition { positionId: string; reason: CloseReason; fractionBps: bigint; closePrice: bigint; realisedPnl: bigint; performanceFee: bigint; penalty: bigint }`
  - `toDbAmount(v: bigint): string` / `fromDbAmount(v: string): bigint`
  - `supabaseRepositories(client: SupabaseClient): PerpRepositories`

- [ ] **Step 1: Write the migration**

Create `indexer/migrations/2026-09-18-perp-position-engine.sql`:

```sql
-- Position engine tables for the perp venue.
--
-- RLS POSTURE — READ THIS BEFORE ADDING A TABLE HERE.
--
-- Postgres does not refuse an RLS-filtered read; it returns ZERO ROWS. A table
-- with RLS enabled and no SELECT policy is not "forbidden" to the anon key the
-- frontend uses — it is silently, permanently EMPTY, and every diagnostic run
-- against it honestly reports "0 rows". That already cost this repo real
-- debugging time once; see 2026-09-02-lock-and-staking-read-grants.sql.
--
-- These tables hold user positions and collateral, so the posture here is the
-- OPPOSITE of the mirror tables in that migration: RLS ON, no anon grants, no
-- SELECT policy, service-role only. The frontend must NEVER read these with the
-- anon key — it reads through an API route that holds the service-role key and
-- filters by the authenticated account. If a frontend query against these
-- tables ever returns an empty array, that is this policy working, not a bug.
--
-- AMOUNTS are numeric(78,0), holding integer wei at the engine's fixed scales:
-- USD amounts at 6dp, prices at 8dp. They are never float, and they arrive from
-- the engine as strings so that JS bigint precision survives the round trip.

-- ---------------------------------------------------------------------------
-- Accounts and markets
-- ---------------------------------------------------------------------------
create table if not exists public.perp_accounts (
  id            uuid primary key default gen_random_uuid(),
  wallet        text        not null unique,
  chain         text        not null,
  kyc_tier      int         not null default 0,
  created_at    timestamptz not null default now()
);

create table if not exists public.perp_markets (
  id                 text        primary key,      -- 'SOL', 'ETH', 'BTC'
  pyth_feed_id       text        not null,
  max_leverage       int,                          -- null = not listed
  params             jsonb       not null,
  halted             boolean     not null default false,
  drift_since        timestamptz,
  -- Funding is charged hourly, but a tick fires several times a SECOND. This
  -- marker is what stops the same hour being charged on every tick.
  last_funding_at    timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists public.perp_depth_samples (
  id          bigserial   primary key,
  market_id   text        not null references public.perp_markets(id),
  depth_usd   numeric(78,0) not null,
  at          timestamptz not null default now()
);

create index if not exists perp_depth_samples_market_at
  on public.perp_depth_samples (market_id, at desc);

-- ---------------------------------------------------------------------------
-- Positions
-- ---------------------------------------------------------------------------
create table if not exists public.perp_positions (
  id            uuid          primary key default gen_random_uuid(),
  account_id    uuid          not null references public.perp_accounts(id),
  market_id     text          not null references public.perp_markets(id),
  side          text          not null check (side in ('long', 'short')),
  collateral    numeric(78,0) not null,
  notional      numeric(78,0) not null,
  entry_price   numeric(78,0) not null,
  funding_owed  numeric(78,0) not null default 0,
  opened_at     timestamptz   not null default now(),
  closed_at     timestamptz,
  close_reason  text          check (close_reason in ('trader','liquidation','force_close','adl'))
);

-- The engine's hottest query: every open position in one market.
create index if not exists perp_positions_open_by_market
  on public.perp_positions (market_id) where closed_at is null;

create index if not exists perp_positions_by_account
  on public.perp_positions (account_id, opened_at desc);

-- ---------------------------------------------------------------------------
-- Ledgers
-- ---------------------------------------------------------------------------
create table if not exists public.perp_funding_accruals (
  id           bigserial     primary key,
  position_id  uuid          not null references public.perp_positions(id),
  amount       numeric(78,0) not null,   -- signed; positive means the trader owes
  at           timestamptz   not null default now()
);

create index if not exists perp_funding_accruals_position
  on public.perp_funding_accruals (position_id, at desc);

create table if not exists public.perp_closes (
  id               bigserial     primary key,
  position_id      uuid          not null references public.perp_positions(id),
  reason           text          not null,
  fraction_bps     numeric(78,0) not null,
  close_price      numeric(78,0) not null,
  realised_pnl     numeric(78,0) not null,
  performance_fee  numeric(78,0) not null,
  penalty          numeric(78,0) not null,
  at               timestamptz   not null default now()
);

-- Single-row running balance. The insurance fund is accounted SEPARATELY from
-- fund equity and is NOT distributable — it is not part of the 50/50 split.
create table if not exists public.perp_insurance_fund (
  id          int           primary key default 1,
  balance     numeric(78,0) not null default 0,
  updated_at  timestamptz   not null default now(),
  constraint perp_insurance_fund_singleton check (id = 1)
);

insert into public.perp_insurance_fund (id, balance)
  values (1, 0) on conflict (id) do nothing;

-- Platform revenue, recorded per accrual WITH ITS SOURCE rather than as a
-- single running total.
--
-- The source breakdown is not bookkeeping nicety: the fund's 50% is net of
-- direct trading costs, so the split cannot be computed from one opaque
-- number, and an investor is entitled to know whether the return came from
-- borrow interest, performance fees or liquidation penalties. Those three
-- lines behave completely differently across a market cycle.
create table if not exists public.perp_revenue (
  id         bigserial     primary key,
  market_id  text          not null references public.perp_markets(id),
  source     text          not null check (source in ('borrow', 'performance_fee', 'penalty_share')),
  amount     numeric(78,0) not null,
  at         timestamptz   not null default now()
);

create index if not exists perp_revenue_market_source
  on public.perp_revenue (market_id, source, at desc);

-- What the execution layer (Spec 2) consumes. This engine publishes; it does
-- not hedge.
create table if not exists public.perp_net_exposure (
  market_id   text          primary key references public.perp_markets(id),
  net_usd     numeric(78,0) not null,
  updated_at  timestamptz   not null default now()
);

-- ---------------------------------------------------------------------------
-- RLS: on everywhere, granted to nobody. Service role bypasses RLS regardless.
-- ---------------------------------------------------------------------------
alter table public.perp_accounts         enable row level security;
alter table public.perp_markets          enable row level security;
alter table public.perp_depth_samples    enable row level security;
alter table public.perp_positions        enable row level security;
alter table public.perp_funding_accruals enable row level security;
alter table public.perp_closes           enable row level security;
alter table public.perp_insurance_fund   enable row level security;
alter table public.perp_net_exposure     enable row level security;
alter table public.perp_revenue          enable row level security;

revoke all on public.perp_accounts, public.perp_markets, public.perp_depth_samples,
               public.perp_positions, public.perp_funding_accruals, public.perp_closes,
               public.perp_insurance_fund, public.perp_net_exposure,
               public.perp_revenue
  from public, anon, authenticated;

-- Sequences too. A bigserial's sequence carries its own grants, so revoking
-- the table alone can still leave nextval() and the current counter reachable.
--
-- NAMED, never `all sequences in schema public`. This database already holds
-- the launchpad's tables, and a schema-wide revoke would strip anon and
-- authenticated of USAGE on sequences backing those tables — silently breaking
-- any insert path the frontend legitimately has. Only the four sequences this
-- migration creates belong to it.
revoke all on sequence
  public.perp_depth_samples_id_seq,
  public.perp_funding_accruals_id_seq,
  public.perp_closes_id_seq,
  public.perp_revenue_id_seq
  from public, anon, authenticated;

-- Verification: NEITHER anon NOR authenticated may hold any privilege on these
-- tables. Expect zero rows.
--
-- Checking only 'anon' would miss exactly the failure this file exists to
-- prevent: the revoke above names both roles, so a verification that inspects
-- one of them cannot detect the other being granted back.
select grantee, table_name, privilege_type
  from information_schema.role_table_grants
 where grantee in ('anon', 'authenticated')
   and table_schema = 'public'
   and table_name like 'perp\_%';
```

- [ ] **Step 2: Write the failing test**

Create `engine/test/db/repositories.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD } from "../../src/core/money.js";
import { toDbAmount, fromDbAmount } from "../../src/db/repositories.js";

describe("amount round-tripping", () => {
  it("sends bigints to Postgres as strings so JS precision survives", () => {
    expect(toDbAmount(10_000n * USD)).toBe("10000000000");
  });

  it("round-trips a value larger than Number.MAX_SAFE_INTEGER without loss", () => {
    const huge = 123_456_789_012_345_678_901_234_567_890n;
    expect(fromDbAmount(toDbAmount(huge))).toBe(huge);
  });

  it("round-trips negative amounts, which funding accruals produce", () => {
    expect(fromDbAmount(toDbAmount(-42n))).toBe(-42n);
  });

  it("parses a numeric that Postgres returned with a trailing .0", () => {
    expect(fromDbAmount("1000.0")).toBe(1000n);
  });

  it("throws on a value that is not an integer amount rather than truncating silently", () => {
    expect(() => fromDbAmount("1000.5")).toThrow(/integer/i);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/db/repositories.test.ts
```

Expected: FAIL — cannot resolve `../../src/db/repositories.js`.

- [ ] **Step 4: Write the client**

Create `engine/src/db/client.ts`:

```ts
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Service role key — full write access, bypasses RLS. Server-side only, never
// expose to the frontend. The perp tables grant nothing to anon or
// authenticated, so this is the ONLY key that can read them.
export function serviceClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("serviceClient: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");
  }
  return createClient(url, key, { auth: { persistSession: false } });
}
```

- [ ] **Step 5: Write the repositories**

Create `engine/src/db/repositories.ts`:

```ts
// Persistence edge. Everything here is impure; nothing in core/ imports it.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Market, DepthSample } from "../core/market.js";
import type { MarketParams } from "../core/config.js";
import type { Position, Side } from "../core/types.js";
import type { CloseReason } from "../core/fees.js";

/**
 * Amounts cross the wire as STRINGS.
 *
 * Postgres numeric(78,0) holds values far beyond Number.MAX_SAFE_INTEGER, and
 * supabase-js will hand back a JS number for a numeric column if you let it —
 * silently rounding a collateral balance. Strings in both directions, bigint
 * everywhere inside.
 */
export function toDbAmount(v: bigint): string {
  return v.toString();
}

export function fromDbAmount(v: string | number): bigint {
  const s = typeof v === "number" ? v.toString() : v;
  const trimmed = s.trim();
  const match = /^(-?\d+)(?:\.0+)?$/.exec(trimmed);
  if (!match) throw new Error(`fromDbAmount: "${s}" is not an integer amount`);
  return BigInt(match[1]!);
}

export interface ClosedPosition {
  positionId: string;
  reason: CloseReason;
  fractionBps: bigint;
  closePrice: bigint;
  realisedPnl: bigint;
  performanceFee: bigint;
  penalty: bigint;
}

/**
 * Platform revenue, broken out by where it came from.
 *
 * Not one aggregate: the fund's 50% is net of direct trading costs, so the
 * split cannot be computed from a single opaque number, and these three lines
 * behave completely differently across a cycle. Borrow interest is steady,
 * performance fees follow trader outcomes, penalty share spikes exactly when
 * the other two are under stress.
 */
export interface RevenueBySource {
  borrow: bigint;
  performanceFee: bigint;
  penaltyShare: bigint;
}

export interface TickEffects {
  marketId: string;
  fundingByPosition: Map<string, bigint>;
  insuranceDelta: bigint;
  revenueBySource: RevenueBySource;
  closes: ClosedPosition[];
  netExposure: bigint;
  driftSince: Date | null;
  /** Advances the market's funding marker by exactly the hours charged. */
  fundingThrough: Date;
  at: Date;
}

export interface PerpRepositories {
  loadOpenPositions(marketId: string): Promise<Position[]>;
  loadMarket(marketId: string): Promise<Market | null>;
  loadDepthSamples(marketId: string, since: Date): Promise<DepthSample[]>;
  loadDriftSince(marketId: string): Promise<Date | null>;
  insuranceBalance(): Promise<bigint>;
  applyTick(t: TickEffects): Promise<void>;
}

interface PositionRow {
  id: string; account_id: string; market_id: string; side: Side;
  collateral: string; notional: string; entry_price: string;
  funding_owed: string; opened_at: string;
}

export function supabaseRepositories(client: SupabaseClient): PerpRepositories {
  return {
    async loadOpenPositions(marketId) {
      const { data, error } = await client
        .from("perp_positions")
        .select("id, account_id, market_id, side, collateral, notional, entry_price, funding_owed, opened_at")
        .eq("market_id", marketId)
        .is("closed_at", null);
      if (error) throw new Error(`loadOpenPositions(${marketId}): ${error.message}`);
      return (data ?? []).map((r: PositionRow) => ({
        id: r.id,
        accountId: r.account_id,
        marketId: r.market_id,
        side: r.side,
        collateral: fromDbAmount(r.collateral),
        notional: fromDbAmount(r.notional),
        entryPrice: fromDbAmount(r.entry_price),
        fundingOwed: fromDbAmount(r.funding_owed),
        openedAt: new Date(r.opened_at),
      }));
    },

    async loadMarket(marketId) {
      const { data, error } = await client
        .from("perp_markets")
        .select("id, max_leverage, params, last_funding_at")
        .eq("id", marketId)
        .maybeSingle();
      if (error) throw new Error(`loadMarket(${marketId}): ${error.message}`);
      if (!data) return null;
      return {
        id: data.id as string,
        params: reviveParams(data.params as Record<string, string | number>),
        currentMaxLeverage: data.max_leverage === null ? null : BigInt(data.max_leverage as number),
        lastFundingAt: new Date(data.last_funding_at as string),
      };
    },

    async loadDepthSamples(marketId, since) {
      const { data, error } = await client
        .from("perp_depth_samples")
        .select("depth_usd, at")
        .eq("market_id", marketId)
        .gte("at", since.toISOString())
        .order("at", { ascending: false });
      if (error) throw new Error(`loadDepthSamples(${marketId}): ${error.message}`);
      return (data ?? []).map((r: { depth_usd: string; at: string }) => ({
        depthUsd: fromDbAmount(r.depth_usd),
        at: new Date(r.at),
      }));
    },

    async loadDriftSince(marketId) {
      const { data, error } = await client
        .from("perp_markets").select("drift_since").eq("id", marketId).maybeSingle();
      if (error) throw new Error(`loadDriftSince(${marketId}): ${error.message}`);
      const raw = data?.drift_since as string | null | undefined;
      return raw ? new Date(raw) : null;
    },

    async insuranceBalance() {
      const { data, error } = await client
        .from("perp_insurance_fund").select("balance").eq("id", 1).single();
      if (error) throw new Error(`insuranceBalance: ${error.message}`);
      return fromDbAmount(data.balance as string);
    },

    async applyTick(t) {
      // One RPC, one transaction. Applying funding, closes and the insurance
      // delta as separate round trips would leave the book inconsistent if the
      // process died between them — and at 20x, "briefly inconsistent" means
      // liquidating against numbers that are already wrong.
      const { error } = await client.rpc("apply_perp_tick", {
        p_market_id: t.marketId,
        p_at: t.at.toISOString(),
        p_funding: Array.from(t.fundingByPosition, ([positionId, amount]) => ({
          position_id: positionId, amount: toDbAmount(amount),
        })),
        p_insurance_delta: toDbAmount(t.insuranceDelta),
        // Zero-amount lines are dropped rather than written: a tick with no
        // liquidations should not leave a row saying it earned nothing.
        p_revenue: (
          [
            ["borrow", t.revenueBySource.borrow],
            ["performance_fee", t.revenueBySource.performanceFee],
            ["penalty_share", t.revenueBySource.penaltyShare],
          ] as const
        )
          .filter(([, amount]) => amount !== 0n)
          .map(([source, amount]) => ({ source, amount: toDbAmount(amount) })),
        p_net_exposure: toDbAmount(t.netExposure),
        p_drift_since: t.driftSince ? t.driftSince.toISOString() : null,
        p_funding_through: t.fundingThrough.toISOString(),
        p_closes: t.closes.map((c) => ({
          position_id: c.positionId, reason: c.reason,
          fraction_bps: toDbAmount(c.fractionBps),
          close_price: toDbAmount(c.closePrice),
          realised_pnl: toDbAmount(c.realisedPnl),
          performance_fee: toDbAmount(c.performanceFee),
          penalty: toDbAmount(c.penalty),
        })),
      });
      if (error) throw new Error(`applyTick(${t.marketId}): ${error.message}`);
    },
  };
}

function reviveParams(raw: Record<string, string | number>): MarketParams {
  const big = (k: string): bigint => {
    const v = raw[k];
    if (v === undefined) throw new Error(`market params missing "${k}"`);
    return BigInt(v);
  };
  return {
    mmBps: big("mmBps"),
    borrowRateBpsPerHour: big("borrowRateBpsPerHour"),
    maxSkewBps: big("maxSkewBps"),
    skewSlope: big("skewSlope"),
    skewEscalationFactor: big("skewEscalationFactor"),
    liquidationPenaltyBps: big("liquidationPenaltyBps"),
    performanceFeeBps: big("performanceFeeBps"),
    partialCloseTargetMultiple: big("partialCloseTargetMultiple"),
    warningMultiple: big("warningMultiple"),
    impactBps: big("impactBps"),
    depthHaircutBps: big("depthHaircutBps"),
    confidenceBreakerBps: big("confidenceBreakerBps"),
    netShortAllowanceBps: big("netShortAllowanceBps"),
    driftGraceMs: Number(raw["driftGraceMs"]),
  };
}
```

- [ ] **Step 6: Write the transaction function**

Append to `indexer/migrations/2026-09-18-perp-position-engine.sql`:

```sql
-- ---------------------------------------------------------------------------
-- One tick, one transaction.
--
-- Funding, closes and the insurance delta must land together or not at all. At
-- 20x, a book that is "briefly inconsistent" is a book being liquidated against
-- numbers that are already wrong.
-- ---------------------------------------------------------------------------
create or replace function public.apply_perp_tick(
  p_market_id       text,
  p_at              timestamptz,
  p_funding         jsonb,
  p_insurance_delta numeric,
  p_revenue_delta   numeric,
  p_net_exposure    numeric,
  p_drift_since     timestamptz,
  p_funding_through timestamptz,
  p_revenue         jsonb,
  p_closes          jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  rec jsonb;
begin
  for rec in select * from jsonb_array_elements(p_funding) loop
    update public.perp_positions
       set funding_owed = funding_owed + (rec->>'amount')::numeric
     where id = (rec->>'position_id')::uuid;

    insert into public.perp_funding_accruals (position_id, amount, at)
      values ((rec->>'position_id')::uuid, (rec->>'amount')::numeric, p_at);
  end loop;

  for rec in select * from jsonb_array_elements(p_closes) loop
    insert into public.perp_closes
      (position_id, reason, fraction_bps, close_price, realised_pnl, performance_fee, penalty, at)
    values
      ((rec->>'position_id')::uuid, rec->>'reason', (rec->>'fraction_bps')::numeric,
       (rec->>'close_price')::numeric, (rec->>'realised_pnl')::numeric,
       (rec->>'performance_fee')::numeric, (rec->>'penalty')::numeric, p_at);

    if (rec->>'fraction_bps')::numeric >= 10000 then
      update public.perp_positions
         set closed_at = p_at, close_reason = rec->>'reason'
       where id = (rec->>'position_id')::uuid;
    else
      update public.perp_positions
         set notional = notional - (notional * (rec->>'fraction_bps')::numeric / 10000)
       where id = (rec->>'position_id')::uuid;
    end if;
  end loop;

  for rec in select * from jsonb_array_elements(p_revenue) loop
    insert into public.perp_revenue (market_id, source, amount, at)
      values (p_market_id, rec->>'source', (rec->>'amount')::numeric, p_at);
  end loop;

  update public.perp_insurance_fund
     set balance = balance + p_insurance_delta, updated_at = p_at
   where id = 1;

  insert into public.perp_net_exposure (market_id, net_usd, updated_at)
       values (p_market_id, p_net_exposure, p_at)
  on conflict (market_id)
    do update set net_usd = excluded.net_usd, updated_at = excluded.updated_at;

  update public.perp_markets
     set drift_since     = p_drift_since,
         last_funding_at = p_funding_through,
         updated_at      = p_at
   where id = p_market_id;
end;
$$;

-- PUBLIC, not just the two named roles.
--
-- CREATE FUNCTION grants EXECUTE to PUBLIC by default, and every role is
-- implicitly a member of PUBLIC — so revoking from anon and authenticated
-- alone leaves the grant they inherit through PUBLIC intact. This function is
-- SECURITY DEFINER with unrestricted write access to positions, collateral and
-- the insurance fund, and PostgREST exposes it as an RPC endpoint. Revoking the
-- tables and leaving this reachable would hand the anon key a writable door
-- into everything the tables were locked down to protect.
revoke all on function public.apply_perp_tick from public, anon, authenticated;

-- Verification: neither role may execute it, by any route. Expect zero rows.
select grantee, privilege_type
  from information_schema.role_routine_grants
 where routine_schema = 'public'
   and routine_name = 'apply_perp_tick'
   and grantee in ('public', 'PUBLIC', 'anon', 'authenticated');
```

- [ ] **Step 7: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/db/repositories.test.ts && npm run typecheck
```

Expected: PASS, 5 tests, and a clean typecheck.

- [ ] **Step 8: Apply the migration**

Run the migration against the Supabase project via the SQL editor or `psql "$DIRECT_URL" -f indexer/migrations/2026-09-18-perp-position-engine.sql`.

Expected: the verification `select` at the end of the tables section returns **zero rows**. If it returns any row, anon has a privilege it must not have — fix before continuing.

- [ ] **Step 9: Commit**

```bash
git add indexer/migrations/2026-09-18-perp-position-engine.sql engine/src/db/client.ts engine/src/db/repositories.ts engine/test/db/repositories.test.ts
git commit -m "Perp schema, service-role only, with one tick applied as one transaction"
```

---

### Task 11: Pyth price source and the confidence breaker

**Files:**
- Create: `engine/src/price/pyth.ts`
- Test: `engine/test/price/pyth.test.ts`

**Interfaces:**
- Consumes: `money.ts` — `PRICE`, `BPS`, `mulDiv`
- Produces:
  - `interface PriceUpdate { marketId: string; price: bigint; confidence: bigint; publishedAt: Date }`
  - `normalisePythPrice(price: string, expo: number): bigint`
  - `confidenceBps(u: PriceUpdate): bigint`
  - `shouldHalt(u: PriceUpdate, breakerBps: bigint): boolean`
  - `subscribe(feedIds: Map<string, string>, onUpdate: (u: PriceUpdate) => void): Promise<() => void>`

- [ ] **Step 1: Write the failing test**

Create `engine/test/price/pyth.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { PRICE } from "../../src/core/money.js";
import { normalisePythPrice, confidenceBps, shouldHalt } from "../../src/price/pyth.js";

const update = (price: bigint, confidence: bigint) => ({
  marketId: "SOL", price, confidence, publishedAt: new Date("2026-09-18T12:00:00Z"),
});

describe("normalisePythPrice", () => {
  it("scales a Pyth -8 exponent feed to the engine's 8dp price scale unchanged", () => {
    expect(normalisePythPrice("14523000000", -8)).toBe(14_523_000_000n);
  });

  it("scales up from a coarser exponent", () => {
    expect(normalisePythPrice("14523", -2)).toBe(145n * PRICE + 23n * PRICE / 100n);
  });

  it("scales down from a finer exponent without losing the integer part", () => {
    expect(normalisePythPrice("14523000000000", -11)).toBe(14_523_000_000n);
  });

  it("rejects a positive exponent, which no supported feed uses", () => {
    expect(() => normalisePythPrice("145", 2)).toThrow(/exponent/i);
  });
});

describe("confidenceBps", () => {
  it("expresses the confidence band as bps of price", () => {
    // 1.00 band on a 100.00 price = 100 bps
    expect(confidenceBps(update(100n * PRICE, 1n * PRICE))).toBe(100n);
  });

  it("is zero on a zero band", () => {
    expect(confidenceBps(update(100n * PRICE, 0n))).toBe(0n);
  });

  it("treats a non-positive price as maximally uncertain rather than dividing by zero", () => {
    expect(confidenceBps(update(0n, 1n * PRICE))).toBe(10_000n);
  });
});

describe("shouldHalt", () => {
  it("does not halt inside the breaker threshold", () => {
    expect(shouldHalt(update(100n * PRICE, PRICE / 2n), 100n)).toBe(false);
  });

  it("halts once the band widens past the threshold", () => {
    expect(shouldHalt(update(100n * PRICE, 2n * PRICE), 100n)).toBe(true);
  });

  it("halts on a zero or negative price, which is never a tradeable print", () => {
    expect(shouldHalt(update(0n, 0n), 100n)).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/price/pyth.test.ts
```

Expected: FAIL — cannot resolve `../../src/price/pyth.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/price/pyth.ts`:

```ts
// Pyth is the mark. Positions NEVER mark to the DEX pool the platform trades
// in — otherwise a trader moves the pool, triggers their own favourable
// liquidation, and drains the fund.
//
// Pyth's own confidence interval doubles as a circuit breaker. The band widens
// during exactly the moves that cause gapped liquidations, so when it exceeds
// the threshold the market halts new positions and liquidations PAUSE rather
// than firing on a bad print.
import { HermesClient } from "@pythnetwork/hermes-client";
import { BPS, PRICE, mulDiv, mulDivUp } from "../core/money.js";

export interface PriceUpdate {
  marketId: string;
  /** PRICE 8dp. */
  price: bigint;
  /** PRICE 8dp. Pyth's confidence band, same scale as price. */
  confidence: bigint;
  publishedAt: Date;
}

/**
 * Pyth publishes an integer mantissa plus a negative exponent. Rescale to 8dp.
 *
 * `round` exists for the confidence band. A feed finer than 8dp truncates, and
 * truncating a confidence band DOWN reports less uncertainty than Pyth actually
 * published — a breaker that trips slightly later than it should. The band
 * rounds up so the error, when there is one, is on the side of halting.
 */
export function normalisePythPrice(
  price: string,
  expo: number,
  round: "down" | "up" = "down",
): bigint {
  if (expo > 0) throw new Error(`normalisePythPrice: unsupported positive exponent ${expo}`);
  const mantissa = BigInt(price);
  const feedScale = 10n ** BigInt(-expo);
  return round === "up"
    ? mulDivUp(mantissa, PRICE, feedScale)
    : mulDiv(mantissa, PRICE, feedScale);
}

export function confidenceBps(u: PriceUpdate): bigint {
  if (u.price <= 0n) return BPS;
  return mulDiv(u.confidence, BPS, u.price);
}

export function shouldHalt(u: PriceUpdate, breakerBps: bigint): boolean {
  if (u.price <= 0n) return true;
  return confidenceBps(u) > breakerBps;
}

const HERMES_URL = process.env.PYTH_HERMES_URL ?? "https://hermes.pyth.network";

/**
 * Subscribe to a set of feeds. Returns an unsubscribe function.
 *
 * `feedIds` maps market id -> Pyth feed id, so the caller never has to know a
 * feed id and the engine never has to know a market symbol.
 */
export async function subscribe(
  feedIds: Map<string, string>,
  onUpdate: (u: PriceUpdate) => void,
): Promise<() => void> {
  const client = new HermesClient(HERMES_URL, {});
  const byFeed = new Map(Array.from(feedIds, ([market, feed]) => [feed.replace(/^0x/, ""), market]));

  const stream = await client.getPriceUpdatesStream(Array.from(feedIds.values()));

  stream.onmessage = (event: MessageEvent) => {
    const payload = JSON.parse(event.data as string) as {
      parsed?: Array<{ id: string; price: { price: string; conf: string; expo: number; publish_time: number } }>;
    };
    for (const entry of payload.parsed ?? []) {
      const marketId = byFeed.get(entry.id.replace(/^0x/, ""));
      if (!marketId) continue;
      onUpdate({
        marketId,
        price: normalisePythPrice(entry.price.price, entry.price.expo),
        confidence: normalisePythPrice(entry.price.conf, entry.price.expo),
        publishedAt: new Date(entry.price.publish_time * 1_000),
      });
    }
  };

  return () => stream.close();
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/price/pyth.test.ts
```

Expected: PASS, 10 tests. Only the pure functions are tested here; `subscribe` is exercised in Task 12 against a fake.

- [ ] **Step 5: Commit**

```bash
git add engine/src/price/pyth.ts engine/test/price/pyth.test.ts
git commit -m "Pyth marks, with its own confidence band as the circuit breaker"
```

---

### Task 12: The tick — orchestration and the purity guard

**Files:**
- Create: `engine/src/service/tick.ts`
- Create: `engine/src/service/main.ts`
- Test: `engine/test/service/tick.test.ts`
- Test: `engine/test/service/purity.test.ts`

**Interfaces:**
- Consumes: every core module, `repositories.ts`, `pyth.ts`
- Produces:
  - `interface TickResult { halted: boolean; effects: TickEffects | null }`
  - `runTick(u: PriceUpdate, repos: PerpRepositories, now: Date): Promise<TickResult>`

- [ ] **Step 1: Write the failing test**

Create `engine/test/service/tick.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD, PRICE } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Position } from "../../src/core/types.js";
import type { PerpRepositories, TickEffects } from "../../src/db/repositories.js";
import { runTick } from "../../src/service/tick.js";

const NOW = new Date("2026-09-18T12:00:00Z");

// Collateral tracks notional at 20x. A fixed default would silently make a
// large-notional position 2000x levered and liquidate it inside tests that are
// meant to be about something else entirely.
function pos(over: Partial<Position> & { id: string }): Position {
  const notional = over.notional ?? 10_000n * USD;
  return {
    accountId: "a", marketId: "SOL", side: "long",
    collateral: notional / 20n,
    notional,
    entryPrice: 100n * PRICE, fundingOwed: 0n,
    openedAt: new Date("2026-09-18T11:00:00Z"),
    ...over,
  };
}

const LAST_FUNDING = new Date("2026-09-18T10:30:00Z");

function fakeRepos(positions: Position[], insurance = 1_000_000n * USD, lastFundingAt = LAST_FUNDING) {
  const applied: TickEffects[] = [];
  const repos: PerpRepositories = {
    loadOpenPositions: async () => positions,
    loadMarket: async () => ({
      id: "SOL", params: DEFAULT_MARKET_PARAMS, currentMaxLeverage: 20n, lastFundingAt,
    }),
    loadDepthSamples: async () => [],
    loadDriftSince: async () => null,
    insuranceBalance: async () => insurance,
    applyTick: async (t) => { applied.push(t); },
  };
  return { repos, applied };
}

const update = (price: bigint, confidence = 0n) => ({
  marketId: "SOL", price, confidence, publishedAt: NOW,
});

describe("runTick", () => {
  it("halts without applying anything when the confidence band is too wide", async () => {
    const { repos, applied } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(100n * PRICE, 5n * PRICE), repos, NOW);
    expect(r.halted).toBe(true);
    expect(r.effects).toBeNull();
    expect(applied).toHaveLength(0);
  });

  it("publishes net exposure for the execution layer to hedge", async () => {
    const { repos, applied } = fakeRepos([
      pos({ id: "1", notional: 1_000_000n * USD }),
      pos({ id: "2", side: "short", notional: 700_000n * USD }),
    ]);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.netExposure).toBe(300_000n * USD);
    expect(applied).toHaveLength(1);
  });

  it("accrues whole elapsed hours and advances the funding marker by exactly that much", async () => {
    // Marker at 10:30, now 12:00 — one whole hour, not one and a half.
    // A BALANCED book, so the skew component is zero and this asserts the
    // borrow charge alone rather than a sum of two rates.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2", side: "short" })]);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.fundingByPosition.get("1")).toBe(950_000n); // 1bp of 9,500 for 1h
    expect(r.effects?.fundingThrough).toEqual(new Date("2026-09-18T11:30:00Z"));
  });

  it("accrues nothing on a tick inside the same hour, and leaves the marker alone", async () => {
    // This is the one that matters: ticks fire several times a SECOND, and
    // re-charging the hour on each would be confiscatory within minutes.
    const lastFunding = new Date("2026-09-18T11:30:00Z");
    const { repos } = fakeRepos(
      [pos({ id: "1" }), pos({ id: "2", side: "short" })],
      1_000_000n * USD,
      lastFunding,
    );
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.fundingByPosition.get("1") ?? 0n).toBe(0n);
    expect(r.effects?.fundingThrough).toEqual(lastFunding);
  });

  it("closes a position that has fallen through maintenance margin", async () => {
    const { repos } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(95n * PRICE), repos, NOW);
    const close = r.effects?.closes.find((c) => c.positionId === "1");
    expect(close?.reason).toBe("liquidation");
    expect(close?.penalty).toBeGreaterThan(0n);
  });

  it("splits the liquidation penalty, sending half to the insurance fund", async () => {
    const { repos } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(95n * PRICE), repos, NOW);
    expect(r.effects!.insuranceDelta).toBeGreaterThan(0n);
    expect(r.effects!.revenueBySource.penaltyShare).toBeGreaterThan(0n);
  });

  it("books revenue against its source rather than as one opaque total", async () => {
    // Borrow accrues on a quiet tick; the penalty share only appears when
    // something is actually liquidated. Conflating them would make the fund's
    // net-of-costs split uncomputable.
    const { repos } = fakeRepos([pos({ id: "1" }), pos({ id: "2", side: "short" })]);
    const quiet = await runTick(update(100n * PRICE), repos, NOW);
    expect(quiet.effects!.revenueBySource.borrow).toBeGreaterThan(0n);
    expect(quiet.effects!.revenueBySource.penaltyShare).toBe(0n);
    expect(quiet.effects!.revenueBySource.performanceFee).toBe(0n);
  });

  it("leaves a healthy book untouched but still publishes exposure", async () => {
    const { repos } = fakeRepos([pos({ id: "1" })]);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.closes).toHaveLength(0);
    expect(r.effects?.netExposure).toBe(10_000n * USD);
  });

  it("starts the drift timer when the book goes net short past the allowance", async () => {
    // Insurance of 0 means the allowance is 0, so any net short is excess.
    const { repos } = fakeRepos([pos({ id: "1", side: "short" })], 0n);
    const r = await runTick(update(100n * PRICE), repos, NOW);
    expect(r.effects?.driftSince).toEqual(NOW);
  });
});
```

Create `engine/test/service/purity.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The constraint that keeps every formula in this engine testable without a
// database or a network. If a core module ever reaches for Supabase or Pyth,
// the financial logic stops being unit-testable and this test is the tripwire.
describe("core purity", () => {
  it("imports nothing from db/, price/ or service/", () => {
    const dir = join(process.cwd(), "src/core");
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join(dir, file), "utf8");
      if (/from\s+"\.\.\/(db|price|service)\//.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("imports no I/O modules at all", () => {
    const dir = join(process.cwd(), "src/core");
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join(dir, file), "utf8");
      if (/from\s+"(node:|@supabase|@pythnetwork)/.test(src)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd engine && npx vitest run test/service/
```

Expected: `tick.test.ts` FAILS to resolve `../../src/service/tick.js`. `purity.test.ts` should already PASS — if it does not, an earlier task leaked an impure import into `core/`; fix that first.

- [ ] **Step 3: Write the tick**

Create `engine/src/service/tick.ts`:

```ts
// One price update, one pass over one market's book.
//
// Order matters and is not arbitrary:
//   1. Halt on a bad print before anything else reads it.
//   2. Accrue funding, so liquidation decisions see what the trader actually owes.
//   3. Evaluate the ladder against the funded equity.
//   4. Assess drift last, on the book as it stands after closes.
//   5. Publish net exposure for the execution layer.
//
// Everything here is orchestration. Every number comes from core/.
import { BPS } from "../core/money.js";
import { buildBook, netExposure } from "../core/book.js";
import { assessDrift, netShortAllowance, selectForceCloses } from "../core/drift.js";
import { closePosition } from "../core/fees.js";
import { accrueFunding } from "../core/funding.js";
import { evaluateLadder, splitPenalty } from "../core/liquidation.js";
import type { Position } from "../core/types.js";
import type { ClosedPosition, PerpRepositories, TickEffects } from "../db/repositories.js";
import { shouldHalt, type PriceUpdate } from "../price/pyth.js";

export interface TickResult {
  halted: boolean;
  effects: TickEffects | null;
}

const HOUR_MS = 3_600_000;

export async function runTick(
  u: PriceUpdate,
  repos: PerpRepositories,
  now: Date,
): Promise<TickResult> {
  const market = await repos.loadMarket(u.marketId);
  if (!market) throw new Error(`runTick: unknown market ${u.marketId}`);

  if (shouldHalt(u, market.params.confidenceBreakerBps)) {
    // Nothing is read, nothing is written. Liquidating on a print Pyth itself
    // is unsure about is how a wide spread becomes a wrongful liquidation.
    return { halted: true, effects: null };
  }

  const positions = await repos.loadOpenPositions(u.marketId);
  const insurance = await repos.insuranceBalance();
  const driftSincePrev = await repos.loadDriftSince(u.marketId);

  const book = buildBook(u.marketId, positions, u.price);
  const allowance = netShortAllowance(insurance, market.params.netShortAllowanceBps);
  const priorDrift = assessDrift(book, allowance, driftSincePrev, now, market.params.driftGraceMs);
  const escalated = priorDrift.kind !== "within";

  // 2. Funding. Whole elapsed hours only — a partial hour accrues next tick.
  const hours = elapsedFundingHours(market.lastFundingAt, now);
  const funding = accrueFunding(positions, book, u.price, market.params, hours, escalated);
  const fundingThrough = hours > 0n
    ? new Date(market.lastFundingAt.getTime() + Number(hours) * HOUR_MS)
    : market.lastFundingAt;

  let insuranceDelta = funding.toInsuranceFund;
  const revenueBySource = {
    borrow: funding.totalBorrowRevenue,
    performanceFee: 0n,
    penaltyShare: 0n,
  };

  // Apply the accrual in memory so the ladder sees funded equity.
  const funded = positions.map((p) => ({
    ...p,
    fundingOwed: p.fundingOwed + (funding.perPosition.get(p.id) ?? 0n),
  }));

  // 3. Ladder.
  const closes: ClosedPosition[] = [];
  const survivors: Position[] = [];

  for (const p of funded) {
    const action = evaluateLadder(p, u.price, market.params);
    if (action.kind === "none") {
      survivors.push(p);
      continue;
    }

    const fraction = action.kind === "full" ? BPS : action.closeFractionBps;
    const reason = "liquidation" as const;
    const outcome = closePosition(p, u.price, fraction, reason, market.params);
    const split = splitPenalty(action.penalty);

    insuranceDelta += split.toInsuranceFund;
    revenueBySource.penaltyShare += split.toRevenue;
    revenueBySource.performanceFee += outcome.performanceFee;

    closes.push({
      positionId: p.id, reason, fractionBps: fraction, closePrice: u.price,
      realisedPnl: outcome.realisedPnl, performanceFee: outcome.performanceFee,
      penalty: action.penalty,
    });

    if (action.kind === "partial") {
      survivors.push({ ...p, notional: p.notional - (p.notional * fraction) / BPS });
    }
  }

  // 4. Drift, reassessed on the book as it stands AFTER closes — liquidating
  // longs is precisely what strands shorts, so measuring before would miss it.
  const bookAfter = buildBook(u.marketId, survivors, u.price);
  const drift = assessDrift(bookAfter, allowance, driftSincePrev, now, market.params.driftGraceMs);

  if (drift.kind === "reducing") {
    const shorts = survivors.filter((p) => p.side === "short");
    for (const p of selectForceCloses(shorts, drift.excess, u.price)) {
      // Force-closed at fair mark with NO liquidation penalty: this trader did
      // nothing wrong, they were stranded by someone else leaving.
      const outcome = closePosition(p, u.price, BPS, "force_close", market.params);
      revenueBySource.performanceFee += outcome.performanceFee;
      closes.push({
        positionId: p.id, reason: "force_close", fractionBps: BPS, closePrice: u.price,
        realisedPnl: outcome.realisedPnl, performanceFee: outcome.performanceFee,
        penalty: 0n,
      });
    }
  }

  // Only FULLY closed positions leave the book.
  //
  // A partial liquidation records a close for the portion it shed while the
  // position itself survives with a reduced notional. Filtering on "appears in
  // closes" would therefore drop it entirely, and the net exposure published
  // below would omit every position deleveraged this tick — leaving the
  // execution layer to under-hedge by exactly that amount, silently, at the
  // precise moment the book is under stress.
  const fullyClosed = new Set(
    closes.filter((c) => c.fractionBps >= BPS).map((c) => c.positionId),
  );
  const remaining = survivors.filter((p) => !fullyClosed.has(p.id));
  const finalBook = buildBook(u.marketId, remaining, u.price);

  const effects: TickEffects = {
    marketId: u.marketId,
    fundingByPosition: funding.perPosition,
    insuranceDelta,
    revenueBySource,
    closes,
    netExposure: netExposure(finalBook),
    driftSince: drift.kind === "within" ? null : drift.since,
    fundingThrough,
    at: now,
  };

  await repos.applyTick(effects);
  return { halted: false, effects };
}

/**
 * Whole hours elapsed since funding was last accrued through.
 *
 * Funding is an hourly charge and a tick fires on every price push — several
 * times a second. This MUST key off the market's own funding marker, not off
 * anything derived from the positions themselves: deriving it from, say, the
 * oldest position's openedAt would return a whole hour on every tick once any
 * position aged past an hour, re-charging the same hour thousands of times.
 *
 * Whole hours only. A partial hour is not accrued and is picked up by a later
 * tick, and the marker advances by exactly the hours charged so nothing is
 * skipped or double-counted.
 */
export function elapsedFundingHours(lastFundingAt: Date, now: Date): bigint {
  const elapsed = now.getTime() - lastFundingAt.getTime();
  if (elapsed < HOUR_MS) return 0n;
  return BigInt(Math.floor(elapsed / HOUR_MS));
}
```

- [ ] **Step 4: Write the entrypoint**

Create `engine/src/service/main.ts`:

```ts
import "dotenv/config";
import { serviceClient } from "../db/client.js";
import { supabaseRepositories } from "../db/repositories.js";
import { subscribe } from "../price/pyth.js";
import { runTick } from "./tick.js";

const FEEDS = new Map<string, string>(
  (process.env.PERP_FEEDS ?? "")
    .split(",")
    .filter(Boolean)
    .map((pair) => {
      const [market, feed] = pair.split(":");
      if (!market || !feed) throw new Error(`PERP_FEEDS entry "${pair}" must be MARKET:FEED_ID`);
      return [market, feed] as [string, string];
    }),
);

async function main(): Promise<void> {
  if (FEEDS.size === 0) throw new Error("PERP_FEEDS is empty — nothing to price");

  const repos = supabaseRepositories(serviceClient());
  const inFlight = new Set<string>();

  const stop = await subscribe(FEEDS, (update) => {
    // One tick per market at a time. Pyth pushes faster than a tick completes,
    // and two concurrent ticks on one market would liquidate the same position
    // twice against two different marks.
    if (inFlight.has(update.marketId)) return;
    inFlight.add(update.marketId);

    runTick(update, repos, new Date())
      .catch((err) => console.error(`[tick] ${update.marketId}:`, err))
      .finally(() => inFlight.delete(update.marketId));
  });

  process.on("SIGINT", () => { stop(); process.exit(0); });
  process.on("SIGTERM", () => { stop(); process.exit(0); });

  console.log(`[engine] running on ${FEEDS.size} market(s)`);
}

main().catch((err) => { console.error(err); process.exit(1); });
```

- [ ] **Step 5: Run the full suite**

```bash
cd engine && npm test && npm run typecheck
```

Expected: all test files PASS, clean typecheck.

- [ ] **Step 6: Commit**

```bash
git add engine/src/service/tick.ts engine/src/service/main.ts engine/test/service/tick.test.ts engine/test/service/purity.test.ts
git commit -m "The tick: halt, accrue, liquidate, reassess drift, publish exposure"
```

---

### Task 13: Open-position validation

Tasks 3 and 4 produced the leverage tier, the max position size and the short cap, but nothing yet consumes them. This is the decision function that does. The HTTP route that calls it is Spec 4; the rule belongs here, with the rest of the risk logic.

**Files:**
- Create: `engine/src/core/open.ts`
- Test: `engine/test/core/open.test.ts`

**Interfaces:**
- Consumes: `money.ts` — `BPS`, `mulDiv`; `market.ts` — `Market`, `maxPositionNotional`; `book.ts` — `canOpenShort`; `types.ts` — `Side`, `BookState`
- Produces:
  - `interface OpenRequest { marketId: string; side: Side; collateral: bigint; notional: bigint }`
  - `type OpenDecision = { ok: true } | { ok: false; reason: OpenRejection }`
  - `type OpenRejection = "market_not_listed" | "market_halted" | "leverage_too_high" | "position_too_large" | "short_capacity_exhausted" | "collateral_too_small"`
  - `validateOpen(req: OpenRequest, market: Market, book: BookState, depthUsd: bigint, halted: boolean, minCollateral: bigint): OpenDecision`

- [ ] **Step 1: Write the failing test**

Create `engine/test/core/open.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { USD } from "../../src/core/money.js";
import { DEFAULT_MARKET_PARAMS } from "../../src/core/config.js";
import type { Market } from "../../src/core/market.js";
import type { BookState } from "../../src/core/types.js";
import { validateOpen } from "../../src/core/open.js";

const DEPTH = 5_000_000n * USD;          // supports 20x, max position 2.5M at 0.5% impact
const MIN_COLLATERAL = 10n * USD;

function market(over: Partial<Market> = {}): Market {
  return {
    id: "SOL",
    params: DEFAULT_MARKET_PARAMS,
    currentMaxLeverage: 20n,
    lastFundingAt: new Date("2026-09-18T11:00:00Z"),
    ...over,
  };
}
const book = (longOi: bigint, shortOi: bigint): BookState => ({ marketId: "SOL", longOi, shortOi });

const req = (over: Partial<Parameters<typeof validateOpen>[0]> = {}) => ({
  marketId: "SOL", side: "long" as const,
  collateral: 500n * USD, notional: 10_000n * USD,
  ...over,
});

describe("validateOpen", () => {
  it("accepts a 20x long inside every limit", () => {
    expect(validateOpen(req(), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL))
      .toEqual({ ok: true });
  });

  it("refuses a market that is not listed", () => {
    const d = validateOpen(req(), market({ currentMaxLeverage: null }), book(0n, 0n), DEPTH, false, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "market_not_listed" });
  });

  it("refuses while the market is halted on a wide confidence band", () => {
    const d = validateOpen(req(), market(), book(0n, 0n), DEPTH, true, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "market_halted" });
  });

  it("refuses leverage above the market's measured tier", () => {
    const d = validateOpen(req({ collateral: 400n * USD }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "leverage_too_high" });
  });

  it("accepts leverage exactly at the tier", () => {
    expect(validateOpen(req({ collateral: 500n * USD, notional: 10_000n * USD }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL))
      .toEqual({ ok: true });
  });

  it("refuses a position larger than a liquidation could exit without moving the price too far", () => {
    const d = validateOpen(
      req({ collateral: 200_000n * USD, notional: 3_000_000n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "position_too_large" });
  });

  it("refuses a short that would take short OI past long OI", () => {
    const d = validateOpen(
      req({ side: "short", collateral: 500n * USD, notional: 10_000n * USD }),
      market(), book(5_000n * USD, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "short_capacity_exhausted" });
  });

  it("accepts a short that stays inside open long interest", () => {
    expect(validateOpen(
      req({ side: "short" }), market(), book(50_000n * USD, 0n), DEPTH, false, MIN_COLLATERAL,
    )).toEqual({ ok: true });
  });

  it("refuses any short at all when there is no long interest to match", () => {
    const d = validateOpen(req({ side: "short" }), market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL);
    expect(d).toEqual({ ok: false, reason: "short_capacity_exhausted" });
  });

  it("refuses dust collateral, which cannot be liquidated economically", () => {
    const d = validateOpen(
      req({ collateral: 1n * USD, notional: 20n * USD }),
      market(), book(0n, 0n), DEPTH, false, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "collateral_too_small" });
  });

  it("checks listing before anything else, so an unlisted market reports the real reason", () => {
    const d = validateOpen(
      req({ collateral: 1n, notional: 10_000_000n * USD }),
      market({ currentMaxLeverage: null }), book(0n, 0n), DEPTH, true, MIN_COLLATERAL,
    );
    expect(d).toEqual({ ok: false, reason: "market_not_listed" });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd engine && npx vitest run test/core/open.test.ts
```

Expected: FAIL — cannot resolve `../../src/core/open.js`.

- [ ] **Step 3: Write the implementation**

Create `engine/src/core/open.ts`:

```ts
// Whether a position may open. Every risk limit the venue has, in one decision.
//
// Note what is NOT here: nothing about deposits, balances or payment. This
// answers "would the book accept this position", and Spec 3 separately answers
// "does this account have the collateral". Keeping them apart means this rule
// is testable without a ledger.
//
// A tier DOWNGRADE reaches traders through this function and only through it.
// Existing positions keep the leverage they opened at — retroactively
// tightening margin on an open position liquidates a trader for something they
// did not do.
import { BPS, mulDivUp } from "./money.js";
import { canOpenShort } from "./book.js";
import { maxPositionNotional, type Market } from "./market.js";
import type { BookState, Side } from "./types.js";

export interface OpenRequest {
  marketId: string;
  side: Side;
  collateral: bigint;
  notional: bigint;
}

export type OpenRejection =
  | "market_not_listed"
  | "market_halted"
  | "leverage_too_high"
  | "position_too_large"
  | "short_capacity_exhausted"
  | "collateral_too_small";

export type OpenDecision = { ok: true } | { ok: false; reason: OpenRejection };

/**
 * Checks run in order of how fundamental they are, so the rejection a trader
 * sees names the real obstacle rather than whichever limit happened to be
 * tested first.
 */
export function validateOpen(
  req: OpenRequest,
  market: Market,
  book: BookState,
  depthUsd: bigint,
  halted: boolean,
  minCollateral: bigint,
): OpenDecision {
  if (market.currentMaxLeverage === null) {
    return { ok: false, reason: "market_not_listed" };
  }
  if (halted) {
    return { ok: false, reason: "market_halted" };
  }
  if (req.collateral < minCollateral) {
    // Below this a liquidation costs more in gas and slippage than the
    // collateral is worth, so the position can never be closed economically.
    return { ok: false, reason: "collateral_too_small" };
  }

  // Rounded UP, deliberately. Truncating the measured ratio would let a
  // position a hair over the tier through — 10,000 USD on 499,999,999 units of
  // collateral is ~20.00000004x, which floors to exactly 200_000n and passes a
  // 20x limit. A gate on platform risk should err toward rejection, the same
  // way every charge in this engine rounds against the trader.
  const leverageBps = mulDivUp(req.notional, BPS, req.collateral);
  if (leverageBps > market.currentMaxLeverage * BPS) {
    return { ok: false, reason: "leverage_too_high" };
  }

  if (req.notional > maxPositionNotional(depthUsd, market.params.impactBps)) {
    return { ok: false, reason: "position_too_large" };
  }

  if (req.side === "short" && !canOpenShort(book, req.notional)) {
    return { ok: false, reason: "short_capacity_exhausted" };
  }

  return { ok: true };
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd engine && npx vitest run test/core/open.test.ts
```

Expected: PASS, 11 tests.

- [ ] **Step 5: Run the whole suite and typecheck**

```bash
cd engine && npm test && npm run typecheck
```

Expected: every test file passes, including `purity.test.ts` — `open.ts` must not have pulled anything impure into `core/`.

- [ ] **Step 6: Commit**

```bash
git add engine/src/core/open.ts engine/test/core/open.test.ts
git commit -m "Every risk limit a new position has to clear, in one decision"
```

---

## What this plan does not build

Stated so the boundary is explicit for whoever picks up Spec 2.

- **No hedging.** The engine writes `perp_net_exposure` and stops. Nothing in `engine/` touches a chain, a DEX, a wallet or a private relay.
- **No deposits or withdrawals.** `perp_accounts` and the `collateral` column exist; the flows that move USDC in and out are Spec 3.
- **No wallet segregation check.** The invariant is real and belongs in the engine's tick, but the wallet registry it asserts against does not exist until Spec 3. Adding the interface now would be inventing a consumer-free abstraction; Spec 3 adds both together.
- **No fee distribution.** Revenue is accumulated as `revenueDelta` per tick. Splitting it 50/50 with the fund, net of direct trading costs, is Spec 3.
- **No shadow ledger.** Counterfactual PnL at other hedge ratios needs the rebalancer from Spec 2 to have something to be counterfactual about.
- **No ADL execution.** `coverShortfall` computes the queue; actually deleveraging the counterparties writes positions the execution layer must then re-hedge, so it lands with Spec 2.
- **No UI.** Spec 4.
