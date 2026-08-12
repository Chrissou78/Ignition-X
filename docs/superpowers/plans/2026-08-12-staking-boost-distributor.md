# Staking Boost Distributor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let anyone fund extra ("boost") rewards for a project's staking pool, paid to stakers in proportion to time-weighted stake, without modifying the already-deployed `StakingPool`.

**Architecture:** A `BoostDistributor` per staking pool (created by a factory) holds funded ERC-20s. A 10% platform fee is taken at funding. Periodically an admin closes an epoch: an off-chain job replays indexed stake changes into time-weighted balances, allocates the epoch amount, publishes a merkle root on-chain, and stakers claim with proofs. The pool itself is never touched — stakers press two buttons, one per contract.

**Tech Stack:** Solidity 0.8.24 + OpenZeppelin 5 (`MerkleProof`, `Ownable2Step`, `ReentrancyGuard`, `SafeERC20`), Hardhat 3 + Ignition, TypeScript, viem, Next.js App Router API routes, Supabase (self-hosted Postgres + PostgREST), wagmi.

## Global Constraints

- Solidity pragma is exactly `0.8.24`; every contract starts `// SPDX-License-Identifier: MIT`.
- Platform fee recipient is `0x72388d2b7ABaC743107a3251C6652B9d49C215C4`. Platform admin/owner is `0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e`.
- `platformFeeBps` starts at `1000` (10%) and its setter must reject any value **above** 1000 — the fee can only ever be lowered.
- Token amounts are captured by **balance delta**, never by the requested amount (fee-on-transfer safety), matching `TokenLocker.lock` and `NFTRevenueDistributor.createDistribution`.
- Every new Supabase table ends its migration with `alter table ... disable row level security;`, `grant select on ... to anon, authenticated;`, and `notify pgrst, 'reload schema';`.
- Every indexed chain event upserts on `(tx_hash, log_index)` so reprocessing a block range is idempotent.
- Any list query over chain events orders by `block_number` then `log_index`, never by `timestamp` — see `frontend/lib/chainOrder.ts`.
- Frontend pure-logic tests are standalone `*.test.mts` scripts run with `npx tsx`, following `frontend/lib/chainOrder.test.mts`. There is no frontend test framework.
- Hardhat tests start with `const { ethers, networkHelpers } = await network.create();` following `test/StakingPool.test.ts`.
- Do not add npm dependencies. The merkle tree is implemented with viem primitives already in the tree.

---

### Task 1: Merkle tree helper (pure TypeScript)

Builds the tree the contract verifies against. Must match OpenZeppelin's `MerkleProof.verify` exactly: leaves are **double-hashed** (`keccak256(keccak256(abi.encode(account, amount)))`) and internal nodes hash the **sorted** pair, which is what makes OZ's commutative `processProof` work.

**Files:**
- Create: `frontend/lib/merkle.ts`
- Test: `frontend/lib/merkle.test.mts`

**Interfaces:**
- Consumes: nothing.
- Produces: `buildMerkleTree(entries: MerkleEntry[]): MerkleTree` where `MerkleEntry = { account: \`0x${string}\`; amount: bigint }` and `MerkleTree = { root: \`0x${string}\`; proofs: Record<string, \`0x${string}\`[]> }` (proofs keyed by lowercased account); `leafHash(account, amount): \`0x${string}\``; `verifyMerkleProof(root, account, amount, proof): boolean`.

- [ ] **Step 1: Write the failing test**

Create `frontend/lib/merkle.test.mts`:

```typescript
// Run: npx tsx lib/merkle.test.mts
// No frontend test framework in this repo, so this is a standalone script.
import { buildMerkleTree, leafHash, verifyMerkleProof } from "./merkle.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const A = "0xAAaAaA00000000000000000000000000000000aA" as const;
const B = "0xBbBbBB00000000000000000000000000000000bB" as const;
const C = "0xCcCcCc00000000000000000000000000000000cC" as const;
const D = "0xDdDdDd00000000000000000000000000000000dD" as const;

console.log("\nSingle-entry tree");
{
  const t = buildMerkleTree([{ account: A, amount: 100n }]);
  check("root equals the only leaf", t.root === leafHash(A, 100n));
  check("proof is empty", t.proofs[A.toLowerCase()].length === 0);
  check("verifies", verifyMerkleProof(t.root, A, 100n, t.proofs[A.toLowerCase()]));
}

console.log("\nEven tree (4 entries)");
{
  const entries = [
    { account: A, amount: 1n },
    { account: B, amount: 2n },
    { account: C, amount: 3n },
    { account: D, amount: 4n },
  ];
  const t = buildMerkleTree(entries);
  for (const e of entries) {
    check(`${e.account.slice(0, 6)} verifies`, verifyMerkleProof(t.root, e.account, e.amount, t.proofs[e.account.toLowerCase()]));
  }
  check("proof depth is 2", t.proofs[A.toLowerCase()].length === 2);
}

console.log("\nOdd tree (3 entries) — the level-promotion case");
{
  const entries = [
    { account: A, amount: 10n },
    { account: B, amount: 20n },
    { account: C, amount: 30n },
  ];
  const t = buildMerkleTree(entries);
  for (const e of entries) {
    check(`${e.account.slice(0, 6)} verifies`, verifyMerkleProof(t.root, e.account, e.amount, t.proofs[e.account.toLowerCase()]));
  }
}

console.log("\nForgery attempts must fail");
{
  const t = buildMerkleTree([
    { account: A, amount: 1n },
    { account: B, amount: 2n },
    { account: C, amount: 3n },
  ]);
  const proofA = t.proofs[A.toLowerCase()];
  check("wrong amount rejected", !verifyMerkleProof(t.root, A, 999n, proofA));
  check("wrong account rejected", !verifyMerkleProof(t.root, D, 1n, proofA));
  check("another member's proof rejected", !verifyMerkleProof(t.root, A, 1n, t.proofs[B.toLowerCase()]));
  check("empty proof rejected", !verifyMerkleProof(t.root, A, 1n, []));
}

console.log("\nDeterminism and ordering");
{
  const e1 = [{ account: A, amount: 1n }, { account: B, amount: 2n }];
  const e2 = [{ account: B, amount: 2n }, { account: A, amount: 1n }];
  check("input order does not change the root", buildMerkleTree(e1).root === buildMerkleTree(e2).root);
  check("case of the address does not change the root",
    buildMerkleTree([{ account: A.toLowerCase() as `0x${string}`, amount: 1n }]).root === buildMerkleTree([{ account: A, amount: 1n }]).root);
}

console.log("\nDuplicate accounts are a programming error");
{
  let threw = false;
  try { buildMerkleTree([{ account: A, amount: 1n }, { account: A, amount: 2n }]); } catch { threw = true; }
  check("duplicate account throws", threw);
}

console.log(failures === 0 ? "\nAll merkle checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd frontend && npx tsx lib/merkle.test.mts
```

Expected: FAIL — `Cannot find module './merkle.js'`.

- [ ] **Step 3: Write the implementation**

Create `frontend/lib/merkle.ts`:

```typescript
// lib/merkle.ts
//
// The merkle tree behind boost-reward claims. Its output is verified
// on-chain by OpenZeppelin's MerkleProof, so two conventions are not
// negotiable and both are copied from OZ's own tooling:
//
//   1. Leaves are DOUBLE hashed — keccak256(keccak256(abi.encode(...))).
//      A single hash lets an attacker present an internal node as if it
//      were a leaf (second-preimage attack), because internal nodes are
//      also 32-byte keccak outputs. The extra round makes leaf and node
//      domains disjoint.
//   2. Internal nodes hash the SORTED pair, which is what lets OZ's
//      processProof recombine without storing left/right positions.
import { concat, encodeAbiParameters, keccak256 } from "viem";

export interface MerkleEntry {
  account: `0x${string}`;
  amount: bigint;
}

export interface MerkleTree {
  root: `0x${string}`;
  /** Keyed by LOWERCASED account, so callers never have to match checksum case. */
  proofs: Record<string, `0x${string}`[]>;
}

export function leafHash(account: `0x${string}`, amount: bigint): `0x${string}` {
  return keccak256(
    keccak256(
      encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }],
        [account, amount]
      )
    )
  );
}

function hashPair(a: `0x${string}`, b: `0x${string}`): `0x${string}` {
  return BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a]));
}

export function buildMerkleTree(entries: MerkleEntry[]): MerkleTree {
  if (entries.length === 0) throw new Error("buildMerkleTree: no entries");

  const seen = new Set<string>();
  for (const e of entries) {
    const key = e.account.toLowerCase();
    if (seen.has(key)) throw new Error(`buildMerkleTree: duplicate account ${e.account}`);
    seen.add(key);
  }

  // Sorted by leaf hash so the root depends only on the SET of entries,
  // never on the order the caller happened to produce them in — otherwise
  // recomputing an epoch could yield a different root from identical data.
  const leaves = entries
    .map((e) => ({ key: e.account.toLowerCase(), hash: leafHash(e.account, e.amount) }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

  const proofs: Record<string, `0x${string}`[]> = {};
  for (const l of leaves) proofs[l.key] = [];

  let level = leaves.map((l) => l.hash);
  // Index of each leaf's current position in `level`, updated per round.
  let positions = leaves.map((_, i) => i);

  while (level.length > 1) {
    const next: `0x${string}`[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) {
        // Odd node promotes unchanged — it gains no sibling this round.
        next.push(level[i]);
      } else {
        next.push(hashPair(level[i], level[i + 1]));
      }
    }
    // Record each leaf's sibling for this round, then move it up.
    positions = positions.map((pos, leafIdx) => {
      const siblingIdx = pos % 2 === 0 ? pos + 1 : pos - 1;
      if (siblingIdx < level.length) proofs[leaves[leafIdx].key].push(level[siblingIdx]);
      return Math.floor(pos / 2);
    });
    level = next;
  }

  return { root: level[0], proofs };
}

/** Mirrors OZ MerkleProof.verify — used by the tests and by the API before
 *  it hands a proof to a user, so a bad proof is caught here rather than as
 *  a failed transaction in someone's wallet. */
export function verifyMerkleProof(
  root: `0x${string}`,
  account: `0x${string}`,
  amount: bigint,
  proof: `0x${string}`[]
): boolean {
  let computed = leafHash(account, amount);
  for (const p of proof) computed = hashPair(computed, p);
  return computed === root;
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd frontend && npx tsx lib/merkle.test.mts
```

Expected: PASS — "All merkle checks passed."

- [ ] **Step 5: Commit**

```bash
git add frontend/lib/merkle.ts frontend/lib/merkle.test.mts
git commit -m "Merkle tree helper for boost reward claims"
```

---

### Task 2: Time-weighted allocation (pure TypeScript)

Turns indexed stake changes into per-wallet integer amounts. This is where the exploit the whole design exists to prevent is actually defeated, so it gets a test that reproduces it.

**Files:**
- Create: `frontend/lib/boostAllocation.ts`
- Test: `frontend/lib/boostAllocation.test.mts`

**Interfaces:**
- Consumes: nothing.
- Produces: `allocateBoost(changes: StakeChange[], opts: { startTime: number; endTime: number; total: bigint }): Allocation[]` where `StakeChange = { wallet: string; delta: bigint; timestamp: number }` (timestamps are unix seconds), `Allocation = { account: \`0x${string}\`; amount: bigint }`. Also `timeWeightedBalances(changes, startTime, endTime): Map<string, bigint>`.

- [ ] **Step 1: Write the failing test**

Create `frontend/lib/boostAllocation.test.mts`:

```typescript
// Run: npx tsx lib/boostAllocation.test.mts
import { allocateBoost, timeWeightedBalances } from "./boostAllocation.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const A = "0xAAaAaA00000000000000000000000000000000aA";
const B = "0xBbBbBB00000000000000000000000000000000bB";
const START = 1_000_000;
const END = START + 1000; // 1000-second epoch
const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

console.log("\nTwo wallets, equal stake, whole epoch");
{
  const changes = [
    { wallet: A, delta: 100n, timestamp: START - 50 },
    { wallet: B, delta: 100n, timestamp: START - 50 },
  ];
  const out = allocateBoost(changes, { startTime: START, endTime: END, total: 1000n });
  check("both get half", out.every((o) => o.amount === 500n), JSON.stringify(out.map(String)));
  check("nothing is lost", sum(out.map((o) => o.amount)) === 1000n);
}

console.log("\nStake that arrives halfway earns half the weight");
{
  const changes = [
    { wallet: A, delta: 100n, timestamp: START - 1 },
    { wallet: B, delta: 100n, timestamp: START + 500 },
  ];
  const w = timeWeightedBalances(changes, START, END);
  check("A weighted 100*1000", w.get(A.toLowerCase()) === 100_000n, String(w.get(A.toLowerCase())));
  check("B weighted 100*500", w.get(B.toLowerCase()) === 50_000n, String(w.get(B.toLowerCase())));
  const out = allocateBoost(changes, { startTime: START, endTime: END, total: 900n });
  const byAcct = Object.fromEntries(out.map((o) => [o.account.toLowerCase(), o.amount]));
  check("A gets two thirds", byAcct[A.toLowerCase()] === 600n, String(byAcct[A.toLowerCase()]));
  check("B gets one third", byAcct[B.toLowerCase()] === 300n, String(byAcct[B.toLowerCase()]));
}

console.log("\nTHE EXPLOIT THIS DESIGN EXISTS TO STOP");
{
  // The attacker holds a large stake only at the very start and the very
  // end of the epoch; a naive "current balance at claim time" scheme would
  // pay them as if they had held it throughout.
  const changes = [
    { wallet: A, delta: 100n, timestamp: START - 1 },       // honest: holds all epoch
    { wallet: B, delta: 1000n, timestamp: START - 1 },      // attacker stakes big
    { wallet: B, delta: -1000n, timestamp: START + 10 },    // ...pulls it straight back out
    { wallet: B, delta: 1000n, timestamp: END - 10 },       // ...and returns just before the close
  ];
  const out = allocateBoost(changes, { startTime: START, endTime: END, total: 10_000n });
  const byAcct = Object.fromEntries(out.map((o) => [o.account.toLowerCase(), o.amount]));
  const honest = byAcct[A.toLowerCase()];
  const attacker = byAcct[B.toLowerCase()];
  // Attacker held 1000 for 20s of 1000s => weight 20k, honest 100 for 1000s => 100k.
  check("honest staker takes the large majority", honest > attacker * 4n, `honest=${honest} attacker=${attacker}`);
  check("attacker gets only their held share", attacker === 1666n, String(attacker));
  check("nothing is lost", sum(out.map((o) => o.amount)) === 10_000n);
}

console.log("\nEdge cases");
{
  check("no stakers yields no allocations", allocateBoost([], { startTime: START, endTime: END, total: 100n }).length === 0);
  const zeroWeight = allocateBoost(
    [{ wallet: A, delta: 100n, timestamp: END + 5 }],
    { startTime: START, endTime: END, total: 100n }
  );
  check("stake arriving after the epoch earns nothing", zeroWeight.length === 0);

  // Full unstake mid-epoch, never returns.
  const w = timeWeightedBalances(
    [{ wallet: A, delta: 100n, timestamp: START }, { wallet: A, delta: -100n, timestamp: START + 250 }],
    START, END
  );
  check("weight stops at the unstake", w.get(A.toLowerCase()) === 25_000n, String(w.get(A.toLowerCase())));

  // Remainder distribution: 3 equal stakers, 10 wei.
  const three = allocateBoost(
    [
      { wallet: A, delta: 1n, timestamp: START },
      { wallet: B, delta: 1n, timestamp: START },
      { wallet: "0xCcCcCc00000000000000000000000000000000cC", delta: 1n, timestamp: START },
    ],
    { startTime: START, endTime: END, total: 10n }
  );
  check("remainder is distributed, not dropped", sum(three.map((o) => o.amount)) === 10n, JSON.stringify(three.map((o) => String(o.amount))));
  check("no allocation is zero", three.every((o) => o.amount > 0n));
}

console.log(failures === 0 ? "\nAll allocation checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd frontend && npx tsx lib/boostAllocation.test.mts
```

Expected: FAIL — `Cannot find module './boostAllocation.js'`.

- [ ] **Step 3: Write the implementation**

Create `frontend/lib/boostAllocation.ts`:

```typescript
// lib/boostAllocation.ts
//
// Decides who earned what share of a boost epoch.
//
// It has to be TIME-WEIGHTED, and that is the entire reason this feature
// needs an off-chain job at all. A contract outside StakingPool can only
// read a wallet's CURRENT stake, so paying from live balances would reward
// someone who staked, withdrew for the whole period, and re-staked just
// before claiming. Replaying the recorded stake changes is what makes that
// wallet earn only the seconds it actually held.
//
// Bonus conversions count as stake: StakingPool.convertToBonus does
// `u.staked += tokensOut`, so the indexer records them as a positive delta
// and they weigh exactly like a normal stake.

export interface StakeChange {
  wallet: string;
  /** Signed: positive on Staked/BonusConverted, negative on Unstaked. */
  delta: bigint;
  /** Unix seconds. */
  timestamp: number;
}

export interface Allocation {
  account: `0x${string}`;
  amount: bigint;
}

/** Σ balance × seconds held, per wallet, clipped to the epoch window. */
export function timeWeightedBalances(
  changes: StakeChange[],
  startTime: number,
  endTime: number
): Map<string, bigint> {
  if (endTime <= startTime) throw new Error("timeWeightedBalances: empty window");

  const ordered = [...changes].sort((a, b) => a.timestamp - b.timestamp);
  const balance = new Map<string, bigint>();
  const weight = new Map<string, bigint>();
  const lastAt = new Map<string, number>();

  const accrue = (wallet: string, until: number) => {
    const bal = balance.get(wallet) ?? 0n;
    const from = lastAt.get(wallet) ?? startTime;
    const clippedUntil = Math.min(until, endTime);
    const clippedFrom = Math.max(from, startTime);
    if (bal > 0n && clippedUntil > clippedFrom) {
      weight.set(wallet, (weight.get(wallet) ?? 0n) + bal * BigInt(clippedUntil - clippedFrom));
    }
    lastAt.set(wallet, clippedUntil > clippedFrom ? clippedUntil : from);
  };

  for (const c of ordered) {
    const wallet = c.wallet.toLowerCase();
    if (c.timestamp > endTime) continue; // after the window: cannot affect it
    accrue(wallet, c.timestamp);
    const next = (balance.get(wallet) ?? 0n) + c.delta;
    // Defensive: a negative balance means the change log is incomplete, and
    // silently continuing would inflate somebody's later weight.
    balance.set(wallet, next < 0n ? 0n : next);
    if (c.timestamp > (lastAt.get(wallet) ?? startTime)) lastAt.set(wallet, Math.max(c.timestamp, startTime));
  }

  // Carry every wallet's final balance to the end of the window.
  for (const wallet of balance.keys()) accrue(wallet, endTime);

  for (const [wallet, w] of weight) if (w === 0n) weight.delete(wallet);
  return weight;
}

/** Pro-rata split of `total` by time-weighted stake. Uses largest-remainder
 *  so the amounts sum to EXACTLY `total` — floor division alone would leave
 *  dust permanently stranded in the epoch. */
export function allocateBoost(
  changes: StakeChange[],
  opts: { startTime: number; endTime: number; total: bigint }
): Allocation[] {
  const { startTime, endTime, total } = opts;
  if (total <= 0n) throw new Error("allocateBoost: total must be positive");

  const weights = timeWeightedBalances(changes, startTime, endTime);
  if (weights.size === 0) return [];

  const totalWeight = [...weights.values()].reduce((a, b) => a + b, 0n);
  if (totalWeight === 0n) return [];

  const rows = [...weights.entries()].map(([wallet, weight]) => {
    const exact = weight * total;
    return { wallet, base: exact / totalWeight, remainder: exact % totalWeight };
  });

  let distributed = rows.reduce((sum, r) => sum + r.base, 0n);
  // Biggest remainder first; wallet address breaks ties so the result is
  // deterministic and an epoch recomputed from the same data is identical.
  rows.sort((a, b) => (b.remainder > a.remainder ? 1 : b.remainder < a.remainder ? -1 : a.wallet < b.wallet ? -1 : 1));
  for (const row of rows) {
    if (distributed >= total) break;
    row.base += 1n;
    distributed += 1n;
  }

  return rows
    .filter((r) => r.base > 0n)
    .map((r) => ({ account: r.wallet as `0x${string}`, amount: r.base }));
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd frontend && npx tsx lib/boostAllocation.test.mts
```

Expected: PASS — "All allocation checks passed."

- [ ] **Step 5: Commit**

```bash
git add frontend/lib/boostAllocation.ts frontend/lib/boostAllocation.test.mts
git commit -m "Time-weighted boost allocation, with a test for the exploit it prevents"
```

---

### Task 3: `BoostDistributor` contract

**Files:**
- Create: `contracts/BoostDistributor.sol`
- Test: `test/BoostDistributor.test.ts`

**Interfaces:**
- Consumes: `frontend/lib/merkle.ts` conventions from Task 1 (double-hashed leaves, sorted pairs) — the tests build a tree by hand to match.
- Produces: `constructor(address stakingPool_, address owner_, address platformRecipient_)`; `fund(address token, uint256 amount)`; `publishEpoch(address token, uint256 amount, bytes32 root, uint64 startTime, uint64 endTime) returns (uint256 epochId)`; `claim(uint256 epochId, uint256 amount, bytes32[] calldata proof)`; `claimMany(uint256[] calldata epochIds, uint256[] calldata amounts, bytes32[][] calldata proofs)`; `reclaimExpired(uint256 epochId)`; `setPlatformFeeBps(uint16)`; `setPlatformRecipient(address)`; views `unallocated(address token)`, `epochs(uint256)`, `hasClaimed(uint256 epochId, address account)`, `epochCount()`.

- [ ] **Step 1: Write the failing test**

Create `test/BoostDistributor.test.ts`:

```typescript
import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

const ZERO = "0x0000000000000000000000000000000000000000";
const EXPIRY = 180 * 24 * 60 * 60;

// Mirrors frontend/lib/merkle.ts: double-hashed leaves, sorted-pair nodes.
function leaf(account: string, amount: bigint): string {
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [account, amount]);
  return ethers.keccak256(ethers.keccak256(encoded));
}
function hashPair(a: string, b: string): string {
  return BigInt(a) < BigInt(b)
    ? ethers.keccak256(ethers.concat([a, b]))
    : ethers.keccak256(ethers.concat([b, a]));
}
/** Tiny tree builder for tests: returns root and each leaf's proof. */
function buildTree(entries: { account: string; amount: bigint }[]) {
  const leaves = entries.map((e) => leaf(e.account, e.amount)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const proofs = new Map<string, string[]>(leaves.map((l) => [l, []]));
  let level = [...leaves];
  let positions = new Map<string, number>(leaves.map((l, i) => [l, i]));
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 === level.length ? level[i] : hashPair(level[i], level[i + 1]));
    }
    for (const [l, pos] of positions) {
      const sib = pos % 2 === 0 ? pos + 1 : pos - 1;
      if (sib < level.length) proofs.get(l)!.push(level[sib]);
      positions.set(l, Math.floor(pos / 2));
    }
    level = next;
  }
  return {
    root: level[0],
    proofOf: (account: string, amount: bigint) => proofs.get(leaf(account, amount))!,
  };
}

async function deployFixture() {
  const [admin, platformRecipient, funder, staker1, staker2, outsider] = await ethers.getSigners();

  const MockERC20 = await ethers.getContractFactory("MockERC20");
  const token = await MockERC20.deploy("Reward", "RWD");
  const Fot = await ethers.getContractFactory("MockFeeOnTransferERC20");
  const fotToken = await Fot.deploy("FeeOnTransfer", "FOT", 1000); // 10% transfer fee

  // The distributor never calls the pool — it only stores the address for
  // the UI and the epoch job — so a plain address is enough here.
  const Distributor = await ethers.getContractFactory("BoostDistributor");
  const distributor = await Distributor.deploy(outsider.address, admin.address, platformRecipient.address);

  for (const who of [funder, staker1]) {
    await token.mint(who.address, ethers.parseEther("1000000"));
    await token.connect(who).approve(await distributor.getAddress(), ethers.MaxUint256);
    await fotToken.mint(who.address, ethers.parseEther("1000000"));
    await fotToken.connect(who).approve(await distributor.getAddress(), ethers.MaxUint256);
  }

  return { admin, platformRecipient, funder, staker1, staker2, outsider, token, fotToken, distributor };
}

describe("BoostDistributor", function () {
  describe("funding", function () {
    it("is permissionless and takes a 10% fee to the platform recipient", async function () {
      const { distributor, token, funder, platformRecipient } = await loadFixture(deployFixture);
      const amount = ethers.parseEther("100");

      await expect(distributor.connect(funder).fund(await token.getAddress(), amount))
        .to.emit(distributor, "Funded")
        .withArgs(await token.getAddress(), funder.address, amount, ethers.parseEther("10"), ethers.parseEther("90"));

      expect(await token.balanceOf(platformRecipient.address)).to.equal(ethers.parseEther("10"));
      expect(await distributor.unallocated(await token.getAddress())).to.equal(ethers.parseEther("90"));
      expect(await token.balanceOf(await distributor.getAddress())).to.equal(ethers.parseEther("90"));
    });

    it("charges the fee on what actually arrived for a fee-on-transfer token", async function () {
      const { distributor, fotToken, funder, platformRecipient } = await loadFixture(deployFixture);
      // 100 sent, 10% burned in transfer => 90 received => 9 fee, 81 to stakers.
      await distributor.connect(funder).fund(await fotToken.getAddress(), ethers.parseEther("100"));
      expect(await distributor.unallocated(await fotToken.getAddress())).to.equal(ethers.parseEther("81"));
      // The recipient receives the fee minus the token's own transfer fee.
      expect(await fotToken.balanceOf(platformRecipient.address)).to.equal(ethers.parseEther("8.1"));
    });

    it("reverts a dust injection whose net after fee is zero", async function () {
      const { distributor, token, funder } = await loadFixture(deployFixture);
      await expect(distributor.connect(funder).fund(await token.getAddress(), 0))
        .to.be.revertedWithCustomError(distributor, "ZeroAmount");
    });
  });

  describe("platform fee configuration", function () {
    it("can be lowered but never raised above the 10% it launched with", async function () {
      const { distributor, admin } = await loadFixture(deployFixture);
      await distributor.connect(admin).setPlatformFeeBps(250);
      expect(await distributor.platformFeeBps()).to.equal(250);
      await expect(distributor.connect(admin).setPlatformFeeBps(1001))
        .to.be.revertedWithCustomError(distributor, "FeeTooHigh");
    });

    it("is owner-only", async function () {
      const { distributor, funder } = await loadFixture(deployFixture);
      await expect(distributor.connect(funder).setPlatformFeeBps(0))
        .to.be.revertedWithCustomError(distributor, "OwnableUnauthorizedAccount");
    });
  });

  describe("publishing an epoch", function () {
    it("moves funds out of unallocated and records the window", async function () {
      const { distributor, token, funder, admin, staker1 } = await loadFixture(deployFixture);
      await distributor.connect(funder).fund(await token.getAddress(), ethers.parseEther("100"));
      const { root } = buildTree([{ account: staker1.address, amount: ethers.parseEther("90") }]);

      await expect(distributor.connect(admin).publishEpoch(await token.getAddress(), ethers.parseEther("90"), root, 1000, 2000))
        .to.emit(distributor, "EpochPublished");

      expect(await distributor.unallocated(await token.getAddress())).to.equal(0);
      expect(await distributor.epochCount()).to.equal(1);
      const epoch = await distributor.epochs(0);
      expect(epoch.token).to.equal(await token.getAddress());
      expect(epoch.amount).to.equal(ethers.parseEther("90"));
      expect(epoch.root).to.equal(root);
    });

    it("reverts when unallocated is short", async function () {
      const { distributor, token, funder, admin, staker1 } = await loadFixture(deployFixture);
      await distributor.connect(funder).fund(await token.getAddress(), ethers.parseEther("10"));
      const { root } = buildTree([{ account: staker1.address, amount: 1n }]);
      await expect(distributor.connect(admin).publishEpoch(await token.getAddress(), ethers.parseEther("100"), root, 1000, 2000))
        .to.be.revertedWithCustomError(distributor, "InsufficientUnallocated");
    });

    it("is owner-only", async function () {
      const { distributor, token, funder, staker1 } = await loadFixture(deployFixture);
      await distributor.connect(funder).fund(await token.getAddress(), ethers.parseEther("10"));
      const { root } = buildTree([{ account: staker1.address, amount: 1n }]);
      await expect(distributor.connect(funder).publishEpoch(await token.getAddress(), 1n, root, 1000, 2000))
        .to.be.revertedWithCustomError(distributor, "OwnableUnauthorizedAccount");
    });
  });

  describe("claiming", function () {
    async function publishedFixture() {
      const base = await loadFixture(deployFixture);
      const { distributor, token, funder, admin, staker1, staker2 } = base;
      await distributor.connect(funder).fund(await token.getAddress(), ethers.parseEther("100"));
      const entries = [
        { account: staker1.address, amount: ethers.parseEther("60") },
        { account: staker2.address, amount: ethers.parseEther("30") },
      ];
      const tree = buildTree(entries);
      await distributor.connect(admin).publishEpoch(await token.getAddress(), ethers.parseEther("90"), tree.root, 1000, 2000);
      return { ...base, tree, entries };
    }

    it("pays a valid proof exactly once", async function () {
      const { distributor, token, staker1, tree } = await publishedFixture();
      const amount = ethers.parseEther("60");
      await expect(distributor.connect(staker1).claim(0, amount, tree.proofOf(staker1.address, amount)))
        .to.emit(distributor, "Claimed");
      expect(await token.balanceOf(staker1.address)).to.equal(amount);

      await expect(distributor.connect(staker1).claim(0, amount, tree.proofOf(staker1.address, amount)))
        .to.be.revertedWithCustomError(distributor, "AlreadyClaimed");
    });

    it("rejects a wrong amount, someone else's proof, and an empty proof", async function () {
      const { distributor, staker1, staker2, tree } = await publishedFixture();
      const good = ethers.parseEther("60");
      await expect(distributor.connect(staker1).claim(0, ethers.parseEther("61"), tree.proofOf(staker1.address, good)))
        .to.be.revertedWithCustomError(distributor, "InvalidProof");
      await expect(distributor.connect(staker2).claim(0, good, tree.proofOf(staker1.address, good)))
        .to.be.revertedWithCustomError(distributor, "InvalidProof");
      await expect(distributor.connect(staker1).claim(0, good, []))
        .to.be.revertedWithCustomError(distributor, "InvalidProof");
    });

    it("claimMany collects several epochs in one transaction", async function () {
      const { distributor, token, funder, admin, staker1 } = await loadFixture(deployFixture);
      await distributor.connect(funder).fund(await token.getAddress(), ethers.parseEther("200"));
      const t1 = buildTree([{ account: staker1.address, amount: ethers.parseEther("50") }]);
      const t2 = buildTree([{ account: staker1.address, amount: ethers.parseEther("70") }]);
      await distributor.connect(admin).publishEpoch(await token.getAddress(), ethers.parseEther("50"), t1.root, 1000, 2000);
      await distributor.connect(admin).publishEpoch(await token.getAddress(), ethers.parseEther("70"), t2.root, 2000, 3000);

      await distributor.connect(staker1).claimMany(
        [0, 1],
        [ethers.parseEther("50"), ethers.parseEther("70")],
        [t1.proofOf(staker1.address, ethers.parseEther("50")), t2.proofOf(staker1.address, ethers.parseEther("70"))]
      );
      expect(await token.balanceOf(staker1.address)).to.equal(ethers.parseEther("120"));
    });

    it("claimMany reverts on mismatched array lengths", async function () {
      const { distributor, staker1, tree } = await publishedFixture();
      await expect(distributor.connect(staker1).claimMany([0], [], []))
        .to.be.revertedWithCustomError(distributor, "LengthMismatch");
    });
  });

  describe("expiry", function () {
    it("returns the unclaimed remainder to unallocated, and only after 180 days", async function () {
      const { distributor, token, funder, admin, staker1, staker2 } = await loadFixture(deployFixture);
      await distributor.connect(funder).fund(await token.getAddress(), ethers.parseEther("100"));
      const entries = [
        { account: staker1.address, amount: ethers.parseEther("60") },
        { account: staker2.address, amount: ethers.parseEther("30") },
      ];
      const tree = buildTree(entries);
      await distributor.connect(admin).publishEpoch(await token.getAddress(), ethers.parseEther("90"), tree.root, 1000, 2000);
      await distributor.connect(staker1).claim(0, ethers.parseEther("60"), tree.proofOf(staker1.address, ethers.parseEther("60")));

      await expect(distributor.connect(admin).reclaimExpired(0))
        .to.be.revertedWithCustomError(distributor, "NotExpired");

      await time.increase(EXPIRY + 1);
      await distributor.connect(admin).reclaimExpired(0);
      // Only staker2's unclaimed 30 comes back.
      expect(await distributor.unallocated(await token.getAddress())).to.equal(ethers.parseEther("30"));

      // A second reclaim must not double-credit.
      await expect(distributor.connect(admin).reclaimExpired(0))
        .to.be.revertedWithCustomError(distributor, "AlreadyExpired");
    });

    it("blocks claims once expired", async function () {
      const { distributor, token, funder, admin, staker1 } = await loadFixture(deployFixture);
      await distributor.connect(funder).fund(await token.getAddress(), ethers.parseEther("100"));
      const tree = buildTree([{ account: staker1.address, amount: ethers.parseEther("90") }]);
      await distributor.connect(admin).publishEpoch(await token.getAddress(), ethers.parseEther("90"), tree.root, 1000, 2000);
      await time.increase(EXPIRY + 1);
      await distributor.connect(admin).reclaimExpired(0);
      await expect(distributor.connect(staker1).claim(0, ethers.parseEther("90"), tree.proofOf(staker1.address, ethers.parseEther("90"))))
        .to.be.revertedWithCustomError(distributor, "EpochExpired");
    });
  });

  describe("deployment", function () {
    it("rejects zero addresses", async function () {
      const Distributor = await ethers.getContractFactory("BoostDistributor");
      const [admin, recipient] = await ethers.getSigners();
      await expect(Distributor.deploy(ZERO, admin.address, recipient.address)).to.be.revertedWithCustomError(Distributor, "ZeroAddress");
      await expect(Distributor.deploy(admin.address, admin.address, ZERO)).to.be.revertedWithCustomError(Distributor, "ZeroAddress");
    });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx hardhat test test/BoostDistributor.test.ts
```

Expected: FAIL — artifact for `BoostDistributor` not found.

- [ ] **Step 3: Write the implementation**

Create `contracts/BoostDistributor.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @title BoostDistributor
/// @notice Extra ("boost") rewards for one already-deployed StakingPool,
///         funded by anyone and paid out per epoch by merkle proof.
/// @dev Why this exists as a separate contract rather than pushing rewards
///      into the pool: the pool's notifyReward is onlyFeeder, the only feeder
///      is FeeLocker, and setFeeder is owner-gated to a non-upgradeable
///      LaunchFactory that has no pass-through for it. Deployed pools are
///      therefore closed to new reward sources, and the decision was to leave
///      them untouched.
///
///      Why merkle epochs rather than reading stake live: this contract can
///      only see a wallet's CURRENT stake, so paying from live balances would
///      reward someone who staked, withdrew for the whole period, and
///      re-staked just before claiming. Shares are instead computed off-chain
///      from recorded stake history (see frontend/lib/boostAllocation.ts) and
///      committed as a root. That makes the root a trusted input — it is
///      reproducible by anyone from public Staked/Unstaked events, and each
///      epoch stores its exact window on-chain so it can be checked.
contract BoostDistributor is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Epoch {
        address token;
        uint256 amount;
        uint256 claimedAmount;
        bytes32 root;
        uint64 startTime; // window the allocation was computed over
        uint64 endTime;
        uint64 publishedAt;
        bool expired;
    }

    uint16 public constant MAX_PLATFORM_FEE_BPS = 1000; // 10%, the rate this launched with
    uint16 private constant BPS_DENOMINATOR = 10000;
    /// @notice How long a published epoch stays claimable.
    uint64 public constant EXPIRY = 180 days;

    /// @notice The StakingPool these boosts are for. Stored for the UI and the
    ///         epoch job; this contract never calls into it.
    address public immutable stakingPool;

    address public platformRecipient;
    uint16 public platformFeeBps = MAX_PLATFORM_FEE_BPS;

    /// @notice Funded but not yet committed to an epoch, per token.
    mapping(address => uint256) public unallocated;

    Epoch[] private _epochs;
    mapping(uint256 => mapping(address => bool)) public hasClaimed;

    event Funded(address indexed token, address indexed funder, uint256 grossAmount, uint256 platformFee, uint256 netAmount);
    event EpochPublished(uint256 indexed epochId, address indexed token, uint256 amount, bytes32 root, uint64 startTime, uint64 endTime);
    event Claimed(uint256 indexed epochId, address indexed account, address indexed token, uint256 amount);
    event Expired(uint256 indexed epochId, uint256 returnedAmount);
    event PlatformFeeUpdated(uint16 bps);
    event PlatformRecipientUpdated(address indexed recipient);

    error ZeroAddress();
    error ZeroAmount();
    error FeeTooHigh();
    error InsufficientUnallocated();
    error InvalidWindow();
    error InvalidProof();
    error AlreadyClaimed();
    error EpochExpired();
    error NotExpired();
    error AlreadyExpired();
    error LengthMismatch();
    error UnknownEpoch();

    constructor(address stakingPool_, address owner_, address platformRecipient_) Ownable(owner_) {
        if (stakingPool_ == address(0) || platformRecipient_ == address(0)) revert ZeroAddress();
        stakingPool = stakingPool_;
        platformRecipient = platformRecipient_;
    }

    // ---------------------------------------------------------------
    // Funding — open to anyone
    // ---------------------------------------------------------------

    /// @notice Add `amount` of any ERC-20 to this pool's boost budget. The
    ///         platform fee is taken here, once, rather than on every claim.
    function fund(address token, uint256 amount) external nonReentrant {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        // Balance delta, not `amount` — a fee-on-transfer token delivers less
        // than it was asked for, and crediting the requested figure would
        // promise stakers tokens this contract never received.
        uint256 balBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();

        uint256 fee = (received * platformFeeBps) / BPS_DENOMINATOR;
        uint256 net = received - fee;
        // A dust injection that would leave stakers nothing must fail rather
        // than quietly becoming pure fee revenue.
        if (net == 0) revert ZeroAmount();

        unallocated[token] += net;

        if (fee > 0) {
            IERC20(token).safeTransfer(platformRecipient, fee);
        }

        emit Funded(token, msg.sender, amount, fee, net);
    }

    // ---------------------------------------------------------------
    // Epochs
    // ---------------------------------------------------------------

    /// @notice Commit part of the budget to a merkle root covering
    ///         [startTime, endTime]. The window is stored so anyone can
    ///         recompute the allocation from public events and check it.
    function publishEpoch(
        address token,
        uint256 amount,
        bytes32 root,
        uint64 startTime,
        uint64 endTime
    ) external onlyOwner returns (uint256 epochId) {
        if (amount == 0) revert ZeroAmount();
        if (root == bytes32(0)) revert InvalidProof();
        if (endTime <= startTime) revert InvalidWindow();
        if (unallocated[token] < amount) revert InsufficientUnallocated();

        unallocated[token] -= amount;
        _epochs.push(
            Epoch({
                token: token,
                amount: amount,
                claimedAmount: 0,
                root: root,
                startTime: startTime,
                endTime: endTime,
                publishedAt: uint64(block.timestamp),
                expired: false
            })
        );
        epochId = _epochs.length - 1;
        emit EpochPublished(epochId, token, amount, root, startTime, endTime);
    }

    function claim(uint256 epochId, uint256 amount, bytes32[] calldata proof) external nonReentrant {
        _claim(epochId, amount, proof);
    }

    /// @notice Collect several epochs in one transaction — stakers should not
    ///         pay gas per epoch just because the platform closed several.
    function claimMany(
        uint256[] calldata epochIds,
        uint256[] calldata amounts,
        bytes32[][] calldata proofs
    ) external nonReentrant {
        if (epochIds.length != amounts.length || epochIds.length != proofs.length) revert LengthMismatch();
        for (uint256 i = 0; i < epochIds.length; i++) {
            _claim(epochIds[i], amounts[i], proofs[i]);
        }
    }

    function _claim(uint256 epochId, uint256 amount, bytes32[] calldata proof) internal {
        if (epochId >= _epochs.length) revert UnknownEpoch();
        Epoch storage e = _epochs[epochId];
        if (e.expired) revert EpochExpired();
        if (hasClaimed[epochId][msg.sender]) revert AlreadyClaimed();

        // Double-hashed leaf: a single hash would let an internal node be
        // presented as a leaf, since both are 32-byte keccak outputs. Matches
        // frontend/lib/merkle.ts.
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(msg.sender, amount))));
        if (!MerkleProof.verify(proof, e.root, leaf)) revert InvalidProof();

        hasClaimed[epochId][msg.sender] = true;
        e.claimedAmount += amount;

        IERC20(e.token).safeTransfer(msg.sender, amount);
        emit Claimed(epochId, msg.sender, e.token, amount);
    }

    /// @notice After EXPIRY, sweep an epoch's unclaimed remainder back into
    ///         the budget. It stays with stakers via a future epoch rather
    ///         than returning to the platform.
    function reclaimExpired(uint256 epochId) external onlyOwner {
        if (epochId >= _epochs.length) revert UnknownEpoch();
        Epoch storage e = _epochs[epochId];
        if (e.expired) revert AlreadyExpired();
        if (block.timestamp < e.publishedAt + EXPIRY) revert NotExpired();

        uint256 remaining = e.amount - e.claimedAmount;
        e.expired = true;
        if (remaining > 0) {
            unallocated[e.token] += remaining;
        }
        emit Expired(epochId, remaining);
    }

    // ---------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------

    /// @dev Capped at the rate this contract launched with, so the fee can
    ///      only ever be lowered — a funder can rely on "at most 10%".
    function setPlatformFeeBps(uint16 bps) external onlyOwner {
        if (bps > MAX_PLATFORM_FEE_BPS) revert FeeTooHigh();
        platformFeeBps = bps;
        emit PlatformFeeUpdated(bps);
    }

    function setPlatformRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        platformRecipient = recipient;
        emit PlatformRecipientUpdated(recipient);
    }

    // ---------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------

    function epochs(uint256 epochId) external view returns (Epoch memory) {
        if (epochId >= _epochs.length) revert UnknownEpoch();
        return _epochs[epochId];
    }

    function epochCount() external view returns (uint256) {
        return _epochs.length;
    }
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx hardhat test test/BoostDistributor.test.ts
```

Expected: PASS — all tests green. If `MockFeeOnTransferERC20`'s constructor signature differs from `(name, symbol, feeBps)`, read `contracts/mocks/MockFeeOnTransferERC20.sol` and adjust the fixture, not the contract.

- [ ] **Step 5: Commit**

```bash
git add contracts/BoostDistributor.sol test/BoostDistributor.test.ts
git commit -m "BoostDistributor: permissionless funding with a 10% fee, merkle epoch claims"
```

---

### Task 4: `BoostDistributorFactory` contract

**Files:**
- Create: `contracts/BoostDistributorFactory.sol`
- Test: `test/BoostDistributorFactory.test.ts`

**Interfaces:**
- Consumes: `BoostDistributor` constructor from Task 3.
- Produces: `constructor(address owner_, address platformRecipient_)`; `createDistributor(address stakingPool) returns (address)`; `distributorOf(address stakingPool) view returns (address)`; `setPlatformRecipient(address)`; event `DistributorCreated(address indexed stakingPool, address indexed distributor)`.

- [ ] **Step 1: Write the failing test**

Create `test/BoostDistributorFactory.test.ts`:

```typescript
import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();
const { loadFixture } = networkHelpers;

const ZERO = "0x0000000000000000000000000000000000000000";

async function deployFixture() {
  const [admin, platformRecipient, anyone, poolA, poolB] = await ethers.getSigners();
  const Factory = await ethers.getContractFactory("BoostDistributorFactory");
  const factory = await Factory.deploy(admin.address, platformRecipient.address);
  return { admin, platformRecipient, anyone, poolA, poolB, factory };
}

describe("BoostDistributorFactory", function () {
  it("creates one distributor per staking pool, owned by the factory owner", async function () {
    const { factory, admin, platformRecipient, anyone, poolA } = await loadFixture(deployFixture);

    await expect(factory.connect(anyone).createDistributor(poolA.address)).to.emit(factory, "DistributorCreated");

    const addr = await factory.distributorOf(poolA.address);
    expect(addr).to.not.equal(ZERO);

    const distributor = await ethers.getContractAt("BoostDistributor", addr);
    expect(await distributor.stakingPool()).to.equal(poolA.address);
    expect(await distributor.owner()).to.equal(admin.address);
    expect(await distributor.platformRecipient()).to.equal(platformRecipient.address);
    expect(await distributor.platformFeeBps()).to.equal(1000);
  });

  it("refuses a second distributor for the same pool", async function () {
    const { factory, poolA } = await loadFixture(deployFixture);
    await factory.createDistributor(poolA.address);
    await expect(factory.createDistributor(poolA.address)).to.be.revertedWithCustomError(factory, "AlreadyExists");
  });

  it("keeps separate pools separate", async function () {
    const { factory, poolA, poolB } = await loadFixture(deployFixture);
    await factory.createDistributor(poolA.address);
    await factory.createDistributor(poolB.address);
    expect(await factory.distributorOf(poolA.address)).to.not.equal(await factory.distributorOf(poolB.address));
  });

  it("rejects a zero pool address", async function () {
    const { factory } = await loadFixture(deployFixture);
    await expect(factory.createDistributor(ZERO)).to.be.revertedWithCustomError(factory, "ZeroAddress");
  });

  it("only the owner can change the platform recipient, and it applies to NEW distributors", async function () {
    const { factory, admin, anyone, poolA } = await loadFixture(deployFixture);
    await expect(factory.connect(anyone).setPlatformRecipient(anyone.address))
      .to.be.revertedWithCustomError(factory, "OwnableUnauthorizedAccount");

    await factory.connect(admin).setPlatformRecipient(anyone.address);
    await factory.createDistributor(poolA.address);
    const distributor = await ethers.getContractAt("BoostDistributor", await factory.distributorOf(poolA.address));
    expect(await distributor.platformRecipient()).to.equal(anyone.address);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx hardhat test test/BoostDistributorFactory.test.ts
```

Expected: FAIL — artifact for `BoostDistributorFactory` not found.

- [ ] **Step 3: Write the implementation**

Create `contracts/BoostDistributorFactory.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {BoostDistributor} from "./BoostDistributor.sol";

/// @title BoostDistributorFactory
/// @notice Creates one BoostDistributor per StakingPool and remembers the
///         mapping, so the frontend can find a pool's distributor from the
///         pool address alone.
/// @dev Creation is permissionless: a distributor holds nothing until someone
///      funds it, its owner is always this factory's owner (never the caller),
///      and one per pool is enforced — so there is nothing to gain by
///      front-running a creation, and no reason to gate it behind admin.
///      Plain `new`, not a clone: these are created rarely (once per pool,
///      by hand) and the deploy cost is paid once, so the clone pattern's
///      extra indirection would buy nothing here.
contract BoostDistributorFactory is Ownable2Step {
    address public platformRecipient;

    mapping(address => address) public distributorOf;

    event DistributorCreated(address indexed stakingPool, address indexed distributor);
    event PlatformRecipientUpdated(address indexed recipient);

    error ZeroAddress();
    error AlreadyExists();

    constructor(address owner_, address platformRecipient_) Ownable(owner_) {
        if (platformRecipient_ == address(0)) revert ZeroAddress();
        platformRecipient = platformRecipient_;
    }

    function createDistributor(address stakingPool) external returns (address distributor) {
        if (stakingPool == address(0)) revert ZeroAddress();
        if (distributorOf[stakingPool] != address(0)) revert AlreadyExists();

        distributor = address(new BoostDistributor(stakingPool, owner(), platformRecipient));
        distributorOf[stakingPool] = distributor;
        emit DistributorCreated(stakingPool, distributor);
    }

    /// @dev Applies to distributors created AFTER this call. Existing ones
    ///      each carry their own setter, deliberately — retargeting live fee
    ///      flows should be an explicit act per distributor, not a silent
    ///      side effect of a factory setting.
    function setPlatformRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        platformRecipient = recipient;
        emit PlatformRecipientUpdated(recipient);
    }
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx hardhat test test/BoostDistributorFactory.test.ts test/BoostDistributor.test.ts
```

Expected: PASS — both suites green.

- [ ] **Step 5: Commit**

```bash
git add contracts/BoostDistributorFactory.sol test/BoostDistributorFactory.test.ts
git commit -m "BoostDistributorFactory: one distributor per staking pool"
```

---

### Task 5: Deploy the factory to testnet

**Files:**
- Create: `ignition/modules/DeployBoostDistributor.ts`
- Modify: `ignition/parameters/robinhoodTestnet.json`, `ignition/parameters/robinhood.json`
- Modify: `frontend/config/chains.ts` (add `boostFactoryAddress` to the interface and the testnet entry)
- Modify: `indexer/src/config/chains.ts` (same field, for Task 6's indexing)

**Interfaces:**
- Consumes: `BoostDistributorFactory` constructor from Task 4.
- Produces: `chainConfig.boostFactoryAddress?: \`0x${string}\`` in both chain configs.

- [ ] **Step 1: Write the Ignition module**

Create `ignition/modules/DeployBoostDistributor.ts`:

```typescript
import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

// Boost rewards (see docs/superpowers/specs/2026-08-12-staking-boost-distributor-design.md).
// Only the factory is deployed here — one distributor per staking pool is
// created afterwards, by hand from the admin UI, because which pools get a
// boost programme is a business decision rather than a deployment step.
export default buildModule("HoodXchangeBoostDistributor", (m) => {
  const admin = m.getParameter("admin");
  const platformRecipient = m.getParameter("platformRecipient");

  const boostFactory = m.contract("BoostDistributorFactory", [admin, platformRecipient]);

  return { boostFactory };
});
```

- [ ] **Step 2: Add the parameters**

Add this entry to **both** `ignition/parameters/robinhoodTestnet.json` and `ignition/parameters/robinhood.json`:

```json
  "HoodXchangeBoostDistributor": {
    "admin": "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e",
    "platformRecipient": "0x72388d2b7ABaC743107a3251C6652B9d49C215C4"
  }
```

- [ ] **Step 3: Compile and deploy to testnet**

```bash
npx hardhat compile
printf 'y\n' | npx hardhat ignition deploy ignition/modules/DeployBoostDistributor.ts --network robinhoodTestnet --parameters ignition/parameters/robinhoodTestnet.json
```

Expected: prints `HoodXchangeBoostDistributor#BoostDistributorFactory - 0x…`. Record that address.

- [ ] **Step 4: Verify on the explorer**

```bash
printf 'y\n' | npx hardhat ignition verify chain-46630 --network robinhoodTestnet
```

Expected: "Contract verified successfully on Sourcify" for `BoostDistributorFactory`. A 429 or 500 from the explorer is an external failure — retry once, then note it and move on.

- [ ] **Step 5: Wire the address into both chain configs**

In `frontend/config/chains.ts`, add to the `ChainUiConfig` interface (next to `nftRevenueDistributorAddress`):

```typescript
  // Boost rewards factory — one BoostDistributor per staking pool is created
  // from it by hand. Undefined on a chain where boosts aren't deployed, which
  // is what hides the whole feature in the UI.
  boostFactoryAddress?: `0x${string}`;
```

Add `boostFactoryAddress: "0x…"` (the deployed address) to the **testnet** chain entry only — mainnet stays undefined until it is deployed there. Mirror the same field and value in `indexer/src/config/chains.ts`.

- [ ] **Step 6: Typecheck and commit**

```bash
cd frontend && npx tsc --noEmit && cd ..
git add ignition/modules/DeployBoostDistributor.ts ignition/parameters/ ignition/deployments/ frontend/config/chains.ts indexer/src/config/chains.ts
git commit -m "Deploy BoostDistributorFactory to robinhood-testnet"
```

---

### Task 6: Record stake-change history in the indexer

The epoch job needs a time series. `staked_balances` holds only current balances and `stake_events` holds only `(tx_hash, log_index)` as a dedupe key, so nothing today can answer "what did this wallet hold last Tuesday".

**Files:**
- Create: `indexer/migrations/2026-08-12-staking-stake-changes.sql`
- Modify: `indexer/src/indexer.ts` (section 5, the `Staked`/`Unstaked`/`BonusConverted` loop around line 549)

**Interfaces:**
- Consumes: nothing.
- Produces: table `public.staking_stake_changes` with columns `chain_id, launch_id, staking_pool_address, wallet_address, delta, tx_hash, log_index, block_number, timestamp`.

- [ ] **Step 1: Write the migration**

Create `indexer/migrations/2026-08-12-staking-stake-changes.sql`:

```sql
-- Time series of every staked-balance change, which boost epochs need and
-- nothing else in the schema provides: staked_balances holds only the CURRENT
-- balance per wallet, and stake_events holds only (tx_hash, log_index) as a
-- dedupe key with no amount, wallet or time attached. Without this table there
-- is no way to compute what a wallet held during a past window, and a boost
-- paid on live balances is farmable by staking only around the claim.
create table if not exists public.staking_stake_changes (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  staking_pool_address text not null,
  wallet_address text not null,
  -- Signed: positive on Staked and on BonusConverted (StakingPool.convertToBonus
  -- does `u.staked += tokensOut`, so a converted bonus really is staked
  -- capital), negative on Unstaked.
  delta numeric not null,
  tx_hash text not null,
  log_index bigint not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (tx_hash, log_index)
);

create index if not exists staking_stake_changes_launch_time_idx
  on public.staking_stake_changes (launch_id, timestamp);
create index if not exists staking_stake_changes_wallet_idx
  on public.staking_stake_changes (lower(wallet_address));

alter table public.staking_stake_changes disable row level security;
grant select on public.staking_stake_changes to anon, authenticated;

notify pgrst, 'reload schema';
```

- [ ] **Step 2: Apply the migration**

Run the SQL against Supabase (same path as every prior migration in `indexer/migrations/`). Confirm it applied:

```bash
curl -s "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/staking_stake_changes?select=id&limit=1" -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY" -H "Authorization: Bearer $NEXT_PUBLIC_SUPABASE_ANON_KEY"
```

Expected: `[]` — an empty array, not an error about a missing relation.

- [ ] **Step 3: Write the change record alongside the existing balance update**

In `indexer/src/indexer.ts`, inside the staking-event loop, immediately **after** the existing `apply_stake_delta` RPC call and before the loop closes, add:

```typescript
        // Time series for boost epochs — apply_stake_delta above keeps only
        // the running balance, which cannot answer "what did this wallet hold
        // during last week's epoch". Same logs, so no extra RPC cost.
        const { error: changeError } = await supabase.from("staking_stake_changes").upsert(
          {
            chain_id: chainRow.id,
            launch_id: launchId,
            staking_pool_address: getAddress(log.address),
            wallet_address: getAddress(user),
            delta: delta.toString(),
            tx_hash: log.transactionHash!,
            log_index: log.logIndex!,
            block_number: log.blockNumber!.toString(),
            timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          },
          { onConflict: "tx_hash,log_index" }
        );
        if (changeError) console.error(`[${cfg.slug}] staking_stake_changes upsert error:`, changeError);
```

If `block` is not already in scope at that point in the loop, fetch it the same way the surrounding section does (`await client.getBlock({ blockNumber: log.blockNumber! })`) and reuse it for both writes rather than fetching twice.

- [ ] **Step 4: Verify against the live chain**

Run the indexer against testnet long enough to cover a stake, or replay a known block range:

```bash
cd indexer && INDEXER_CHAINS=robinhood npm start
```

Then confirm rows arrive and that re-processing does not duplicate them:

```bash
curl -s "$NEXT_PUBLIC_SUPABASE_URL/rest/v1/staking_stake_changes?select=wallet_address,delta,timestamp&order=block_number.desc,log_index.desc&limit=5" -H "apikey: $NEXT_PUBLIC_SUPABASE_ANON_KEY" -H "Authorization: Bearer $NEXT_PUBLIC_SUPABASE_ANON_KEY"
```

Expected: rows whose `delta` signs match the events (positive for `Staked`, negative for `Unstaked`), and a stable row count when the same range is indexed twice.

- [ ] **Step 5: Commit**

```bash
git add indexer/migrations/2026-08-12-staking-stake-changes.sql indexer/src/indexer.ts
git commit -m "Index stake-change history for boost epochs"
```

---

### Task 7: Epoch tables and the admin compute-epoch route

**Files:**
- Create: `indexer/migrations/2026-08-12-boost-epochs.sql`
- Create: `frontend/app/api/admin/boost/compute-epoch/route.ts`

**Interfaces:**
- Consumes: `allocateBoost` (Task 2), `buildMerkleTree` (Task 1), `staking_stake_changes` (Task 6).
- Produces: tables `boost_epochs`, `boost_allocations`; `POST /api/admin/boost/compute-epoch` taking `{ wallet, signature, timestamp, launchId, distributorAddress, token, amount, startTime, endTime }` and returning `{ root, epochKey, allocationCount, totalAllocated, preview: [{ account, amount }] }`.

- [ ] **Step 1: Write the migration**

Create `indexer/migrations/2026-08-12-boost-epochs.sql`:

```sql
-- Computed boost epochs and their per-wallet allocations. The merkle root is
-- published on-chain by the admin; these rows are what let the claim API hand
-- a user their proof without recomputing the whole tree per request.
create table if not exists public.boost_epochs (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  distributor_address text not null,
  token_address text not null,
  total_amount numeric not null,
  merkle_root text not null,
  start_time timestamptz not null,
  end_time timestamptz not null,
  -- Set once the admin's publishEpoch transaction confirms. Until then the
  -- epoch exists off-chain only and must not be offered for claiming.
  onchain_epoch_id bigint,
  published_tx_hash text,
  created_at timestamptz not null default now(),
  unique (distributor_address, merkle_root)
);

create table if not exists public.boost_allocations (
  id bigint generated always as identity primary key,
  epoch_id bigint not null references public.boost_epochs(id) on delete cascade,
  wallet_address text not null,
  amount numeric not null,
  -- JSON array of 32-byte hex siblings, in order.
  proof jsonb not null,
  unique (epoch_id, wallet_address)
);

create index if not exists boost_allocations_wallet_idx on public.boost_allocations (lower(wallet_address));
create index if not exists boost_epochs_launch_idx on public.boost_epochs (launch_id);

alter table public.boost_epochs disable row level security;
alter table public.boost_allocations disable row level security;
grant select on public.boost_epochs to anon, authenticated;
grant select on public.boost_allocations to anon, authenticated;

notify pgrst, 'reload schema';
```

Apply it and confirm both tables respond to a `select=id&limit=1` query with `[]`.

- [ ] **Step 2: Write the compute route**

Create `frontend/app/api/admin/boost/compute-epoch/route.ts`:

```typescript
// Computes a boost epoch: replays indexed stake changes over the window,
// allocates the amount by time-weighted stake, builds the merkle tree, and
// stores the allocations with their proofs. It does NOT touch the chain — the
// admin publishes the returned root themselves, so a computation can always be
// reviewed before it becomes binding.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAddress } from "viem";
import { verifyAdmin } from "@/lib/adminAuth";
import { allocateBoost } from "@/lib/boostAllocation";
import { buildMerkleTree } from "@/lib/merkle";

const supabaseAdmin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, launchId, distributorAddress, token, amount, startTime, endTime } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!launchId || !distributorAddress || !token || !amount || !startTime || !endTime) {
    return NextResponse.json({ error: "launchId, distributorAddress, token, amount, startTime and endTime are all required" }, { status: 400 });
  }

  const startSec = Math.floor(new Date(startTime).getTime() / 1000);
  const endSec = Math.floor(new Date(endTime).getTime() / 1000);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
    return NextResponse.json({ error: "endTime must be after startTime" }, { status: 400 });
  }

  let total: bigint;
  try {
    total = BigInt(amount);
  } catch {
    return NextResponse.json({ error: "amount must be an integer string in the token's smallest unit" }, { status: 400 });
  }
  if (total <= 0n) return NextResponse.json({ error: "amount must be positive" }, { status: 400 });

  // Every change from the beginning of time up to the window's end — a wallet's
  // balance during the window depends on everything that happened BEFORE it,
  // so this cannot be filtered to the window alone.
  const { data: changes, error } = await supabaseAdmin
    .from("staking_stake_changes")
    .select("wallet_address, delta, timestamp")
    .eq("launch_id", launchId)
    .lte("timestamp", new Date(endSec * 1000).toISOString())
    .order("block_number", { ascending: true })
    .order("log_index", { ascending: true });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const allocations = allocateBoost(
    (changes ?? []).map((c) => ({
      wallet: c.wallet_address as string,
      delta: BigInt(c.delta as string),
      timestamp: Math.floor(new Date(c.timestamp as string).getTime() / 1000),
    })),
    { startTime: startSec, endTime: endSec, total }
  );

  if (allocations.length === 0) {
    return NextResponse.json({ error: "Nobody held stake during that window — nothing to allocate" }, { status: 400 });
  }

  const tree = buildMerkleTree(allocations.map((a) => ({ account: getAddress(a.account), amount: a.amount })));

  const { data: chainRow } = await supabaseAdmin.from("launches").select("chain_id").eq("id", launchId).single();
  if (!chainRow) return NextResponse.json({ error: "Unknown launch" }, { status: 400 });

  const { data: epochRow, error: epochError } = await supabaseAdmin
    .from("boost_epochs")
    .insert({
      chain_id: chainRow.chain_id,
      launch_id: launchId,
      distributor_address: getAddress(distributorAddress),
      token_address: getAddress(token),
      total_amount: total.toString(),
      merkle_root: tree.root,
      start_time: new Date(startSec * 1000).toISOString(),
      end_time: new Date(endSec * 1000).toISOString(),
    })
    .select("id")
    .single();

  if (epochError) return NextResponse.json({ error: epochError.message }, { status: 500 });

  const rows = allocations.map((a) => ({
    epoch_id: epochRow.id,
    wallet_address: getAddress(a.account),
    amount: a.amount.toString(),
    proof: tree.proofs[a.account.toLowerCase()],
  }));
  // Chunked so a large staker set doesn't exceed the request size limit.
  for (let i = 0; i < rows.length; i += 500) {
    const { error: allocError } = await supabaseAdmin.from("boost_allocations").insert(rows.slice(i, i + 500));
    if (allocError) return NextResponse.json({ error: allocError.message }, { status: 500 });
  }

  return NextResponse.json({
    root: tree.root,
    epochKey: epochRow.id,
    allocationCount: allocations.length,
    totalAllocated: allocations.reduce((sum, a) => sum + a.amount, 0n).toString(),
    preview: allocations.slice(0, 10).map((a) => ({ account: a.account, amount: a.amount.toString() })),
  });
}
```

- [ ] **Step 3: Add the route that records the on-chain id after publishing**

Append to the same file:

```typescript
// Called after the admin's publishEpoch transaction confirms, so the claim API
// can start serving this epoch. Kept separate from computing it: an epoch that
// was computed but never published on-chain must never be claimable.
export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, epochKey, onchainEpochId, txHash } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (epochKey === undefined || onchainEpochId === undefined || !txHash) {
    return NextResponse.json({ error: "epochKey, onchainEpochId and txHash are required" }, { status: 400 });
  }

  const { error } = await supabaseAdmin
    .from("boost_epochs")
    .update({ onchain_epoch_id: onchainEpochId, published_tx_hash: txHash })
    .eq("id", epochKey);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
```

- [ ] **Step 4: Verify the route**

Start the dev server via the Browser pane's `preview_start` (never `npm run dev` in Bash), then from the page console:

```javascript
fetch('/api/admin/boost/compute-epoch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ wallet: '0x0000000000000000000000000000000000000000', signature: '0x00', timestamp: Date.now() }) })
  .then(async r => ({ status: r.status, body: await r.text() }))
```

Expected: `403 {"error":"Unauthorized"}` — proving the route loads (no import-time break) and the admin gate holds.

- [ ] **Step 5: Commit**

```bash
git add indexer/migrations/2026-08-12-boost-epochs.sql "frontend/app/api/admin/boost/compute-epoch/route.ts"
git commit -m "Boost epoch tables and the admin compute-epoch route"
```

---

### Task 8: Public claimable-proofs API

**Files:**
- Create: `frontend/app/api/boost/claimable/route.ts`
- Create: `frontend/lib/boostApi.ts`

**Interfaces:**
- Consumes: `boost_epochs` / `boost_allocations` (Task 7).
- Produces: `GET /api/boost/claimable?launchId=&wallet=` returning `{ claims: BoostClaim[] }` with `BoostClaim = { epochKey: number; onchainEpochId: number; distributorAddress: string; tokenAddress: string; amount: string; proof: string[]; startTime: string; endTime: string }`; and client helper `getBoostClaims(launchId, wallet): Promise<BoostClaim[]>`.

- [ ] **Step 1: Write the route**

Create `frontend/app/api/boost/claimable/route.ts`:

```typescript
// A wallet's unclaimed boost allocations, with proofs. Public: a proof is not
// a secret — it only ever unlocks that wallet's own allocation, and the
// contract checks msg.sender against the leaf.
//
// Only epochs already published on-chain are returned. An epoch computed but
// not yet published has no id to claim against and would produce a confusing
// failed transaction.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isAddress, getAddress } from "viem";

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);

export async function GET(req: NextRequest) {
  const launchId = req.nextUrl.searchParams.get("launchId");
  const wallet = req.nextUrl.searchParams.get("wallet");

  if (!launchId || !wallet || !isAddress(wallet)) {
    return NextResponse.json({ error: "launchId and a valid wallet are required" }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("boost_allocations")
    .select("amount, proof, boost_epochs!inner (id, onchain_epoch_id, distributor_address, token_address, start_time, end_time, launch_id)")
    .ilike("wallet_address", getAddress(wallet))
    .eq("boost_epochs.launch_id", Number(launchId))
    .not("boost_epochs.onchain_epoch_id", "is", null);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const claims = (data ?? []).map((row: any) => ({
    epochKey: row.boost_epochs.id,
    onchainEpochId: Number(row.boost_epochs.onchain_epoch_id),
    distributorAddress: row.boost_epochs.distributor_address,
    tokenAddress: row.boost_epochs.token_address,
    amount: String(row.amount),
    proof: row.proof as string[],
    startTime: row.boost_epochs.start_time,
    endTime: row.boost_epochs.end_time,
  }));

  // Oldest epoch first, so a claimMany built from this list expires-soonest
  // first if it ever has to be truncated.
  claims.sort((a, b) => a.onchainEpochId - b.onchainEpochId);

  return NextResponse.json({ claims });
}
```

- [ ] **Step 2: Write the client helper**

Create `frontend/lib/boostApi.ts`:

```typescript
// lib/boostApi.ts
export interface BoostClaim {
  epochKey: number;
  onchainEpochId: number;
  distributorAddress: `0x${string}`;
  tokenAddress: `0x${string}`;
  amount: string;
  proof: `0x${string}`[];
  startTime: string;
  endTime: string;
}

export async function getBoostClaims(launchId: number | string, wallet: string): Promise<BoostClaim[]> {
  const res = await fetch(`/api/boost/claimable?launchId=${launchId}&wallet=${wallet}`);
  if (!res.ok) return [];
  const json = await res.json().catch(() => ({}));
  return (json.claims ?? []) as BoostClaim[];
}
```

- [ ] **Step 3: Verify the route rejects bad input and returns a shape**

With the dev server running, from the page console:

```javascript
Promise.all([
  fetch('/api/boost/claimable').then(r => r.status),
  fetch('/api/boost/claimable?launchId=1&wallet=notanaddress').then(r => r.status),
  fetch('/api/boost/claimable?launchId=1&wallet=0x0000000000000000000000000000000000000001').then(async r => [r.status, await r.text()]),
])
```

Expected: `400`, `400`, and `200 {"claims":[]}` — the third proves the query runs and the joins resolve even with no data.

- [ ] **Step 4: Commit**

```bash
git add "frontend/app/api/boost/claimable/route.ts" frontend/lib/boostApi.ts
git commit -m "Public boost claim/proof API"
```

---

### Task 9: Stake page — bonus claim button and funding control

**Files:**
- Modify: `frontend/config/abis.ts` (add `boostDistributorAbi`, `boostDistributorFactoryAbi`)
- Create: `frontend/components/stake/BoostPanel.tsx`
- Modify: `frontend/components/stake/StakingPanel.tsx` (render `<BoostPanel />` beneath the existing claim controls)

**Interfaces:**
- Consumes: `getBoostClaims` / `BoostClaim` (Task 8), `boostFactoryAddress` (Task 5), contract functions from Task 3.
- Produces: `<BoostPanel chain={ChainUiConfig} launchId={number|string} poolAddress={\`0x${string}\`} symbol={string} />`.

- [ ] **Step 1: Add the ABIs**

Append to `frontend/config/abis.ts`:

```typescript
export const boostDistributorFactoryAbi = [
  { type: "function", name: "createDistributor", stateMutability: "nonpayable", inputs: [{ name: "stakingPool", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "distributorOf", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "platformRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "event", name: "DistributorCreated", inputs: [{ name: "stakingPool", type: "address", indexed: true }, { name: "distributor", type: "address", indexed: true }], anonymous: false },
  { type: "error", name: "AlreadyExists", inputs: [] },
  { type: "error", name: "ZeroAddress", inputs: [] },
] as const;

export const boostDistributorAbi = [
  { type: "function", name: "fund", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "claim", stateMutability: "nonpayable", inputs: [{ name: "epochId", type: "uint256" }, { name: "amount", type: "uint256" }, { name: "proof", type: "bytes32[]" }], outputs: [] },
  { type: "function", name: "claimMany", stateMutability: "nonpayable", inputs: [{ name: "epochIds", type: "uint256[]" }, { name: "amounts", type: "uint256[]" }, { name: "proofs", type: "bytes32[][]" }], outputs: [] },
  { type: "function", name: "publishEpoch", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }, { name: "root", type: "bytes32" }, { name: "startTime", type: "uint64" }, { name: "endTime", type: "uint64" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "reclaimExpired", stateMutability: "nonpayable", inputs: [{ name: "epochId", type: "uint256" }], outputs: [] },
  { type: "function", name: "unallocated", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "hasClaimed", stateMutability: "view", inputs: [{ name: "", type: "uint256" }, { name: "", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "epochCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "platformFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "stakingPool", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "event", name: "Funded", inputs: [{ name: "token", type: "address", indexed: true }, { name: "funder", type: "address", indexed: true }, { name: "grossAmount", type: "uint256", indexed: false }, { name: "platformFee", type: "uint256", indexed: false }, { name: "netAmount", type: "uint256", indexed: false }], anonymous: false },
  { type: "event", name: "Claimed", inputs: [{ name: "epochId", type: "uint256", indexed: true }, { name: "account", type: "address", indexed: true }, { name: "token", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }], anonymous: false },
  { type: "error", name: "AlreadyClaimed", inputs: [] },
  { type: "error", name: "InvalidProof", inputs: [] },
  { type: "error", name: "EpochExpired", inputs: [] },
  { type: "error", name: "ZeroAmount", inputs: [] },
] as const;
```

- [ ] **Step 2: Write the panel**

Create `frontend/components/stake/BoostPanel.tsx`:

```typescript
"use client";

// Boost rewards: extra rewards funded by anyone, paid per epoch by merkle
// proof from a BoostDistributor. Deliberately a SEPARATE claim button from the
// pool's own claim — they are two different contracts, and a staker should be
// able to see which payout came from where.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatEther, parseEther } from "viem";
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { Gift } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { boostDistributorAbi, boostDistributorFactoryAbi, erc20Abi } from "@/config/abis";
import { getBoostClaims, BoostClaim } from "@/lib/boostApi";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

export function BoostPanel({
  chain, launchId, poolAddress, symbol,
}: {
  chain: ChainUiConfig;
  launchId: number | string;
  poolAddress: `0x${string}`;
  symbol: string;
}) {
  const { address: sender } = useAccount();
  const [fundAmount, setFundAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();

  const { data: distributorAddress } = useReadContract({
    address: chain.boostFactoryAddress,
    abi: boostDistributorFactoryAbi,
    functionName: "distributorOf",
    args: [poolAddress],
    chainId: chain.chainId,
    query: { enabled: Boolean(chain.boostFactoryAddress) },
  });

  const distributor = distributorAddress && distributorAddress !== "0x0000000000000000000000000000000000000000"
    ? (distributorAddress as `0x${string}`)
    : undefined;

  const { data: feeBps } = useReadContract({
    address: distributor, abi: boostDistributorAbi, functionName: "platformFeeBps", chainId: chain.chainId,
    query: { enabled: Boolean(distributor) },
  });

  const { data: claims, refetch: refetchClaims } = useQuery({
    queryKey: ["boostClaims", launchId, sender],
    queryFn: () => getBoostClaims(launchId, sender as string),
    enabled: Boolean(sender && distributor),
  });

  const openClaims: BoostClaim[] = useMemo(() => claims ?? [], [claims]);
  const totalClaimable = useMemo(
    () => openClaims.reduce((sum, c) => sum + BigInt(c.amount), 0n),
    [openClaims]
  );

  const { writeContractAsync, isPending } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: txHash, query: { enabled: Boolean(txHash) } });

  const feePct = feeBps !== undefined ? Number(feeBps) / 100 : 10;
  const parsedFund = useMemo(() => {
    try { return fundAmount.trim() ? parseEther(fundAmount.trim()) : 0n; } catch { return 0n; }
  }, [fundAmount]);
  const feeAmount = (parsedFund * BigInt(Math.round(feePct * 100))) / 10000n;
  const netAmount = parsedFund - feeAmount;

  async function handleClaim() {
    if (!distributor || openClaims.length === 0) return;
    setError(null);
    try {
      const hash = await writeContractAsync({
        address: distributor,
        abi: boostDistributorAbi,
        functionName: "claimMany",
        args: [
          openClaims.map((c) => BigInt(c.onchainEpochId)),
          openClaims.map((c) => BigInt(c.amount)),
          openClaims.map((c) => c.proof),
        ],
        chainId: chain.chainId,
      });
      setTxHash(hash);
      refetchClaims();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Claim failed");
    }
  }

  async function handleFund() {
    if (!distributor || parsedFund === 0n) return;
    setError(null);
    try {
      // Approve exactly what's being funded, never infinite — same rule the
      // swap panel follows.
      const approveHash = await writeContractAsync({
        address: chain.wethAddress,
        abi: erc20Abi,
        functionName: "approve",
        args: [distributor, parsedFund],
        chainId: chain.chainId,
      });
      setTxHash(approveHash);
      const hash = await writeContractAsync({
        address: distributor,
        abi: boostDistributorAbi,
        functionName: "fund",
        args: [chain.wethAddress, parsedFund],
        chainId: chain.chainId,
      });
      setTxHash(hash);
      setFundAmount("");
    } catch (err: any) {
      setError(err?.shortMessage ?? "Funding failed");
    }
  }

  // No factory on this chain, or no distributor for this pool yet — the whole
  // feature simply isn't there, so show nothing rather than a dead panel.
  if (!chain.boostFactoryAddress || !distributor) return null;

  return (
    <Panel className="space-y-3">
      <div className="flex items-center gap-2">
        <Gift size={15} className="text-gold" />
        <h3 className="font-display font-bold uppercase text-sm">Bonus rewards</h3>
      </div>

      <p className="text-[11px] text-muted">
        Extra rewards anyone can add to this pool, shared by how long you actually held your stake. They settle in
        periods rather than accruing live, so a bonus appears once its period closes. Each period&rsquo;s shares are
        computed by HoodXchange from public stake events and committed on-chain, so anyone can recheck them.
      </p>

      <div className="flex justify-between items-center text-sm border-t border-line pt-3">
        <span className="text-muted">Claimable now</span>
        <span className="font-mono text-cream">{formatEther(totalClaimable)}</span>
      </div>

      <Button onClick={handleClaim} disabled={totalClaimable === 0n || isPending || receipt.isLoading} className="w-full">
        {isPending || receipt.isLoading ? "Claiming…" : "Claim bonus"}
      </Button>

      <div className="border-t border-line pt-3 space-y-2">
        <label className="text-xs text-muted block">Fund a bonus for this pool</label>
        <div className="flex gap-2">
          <input
            value={fundAmount}
            onChange={(e) => setFundAmount(e.target.value)}
            placeholder="0.0"
            inputMode="decimal"
            className="flex-1 min-w-0 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
          />
          <Button onClick={handleFund} disabled={parsedFund === 0n || isPending} variant="ghost">
            Fund WETH
          </Button>
        </div>
        {parsedFund > 0n && (
          <p className="text-[11px] text-muted">
            <span className="text-cream">{formatEther(netAmount)}</span> WETH goes to {symbol} stakers ·{" "}
            {formatEther(feeAmount)} platform fee ({feePct}%)
          </p>
        )}
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}
```

- [ ] **Step 3: Render it from the staking panel**

In `frontend/components/stake/StakingPanel.tsx`, add the import:

```typescript
import { BoostPanel } from "@/components/stake/BoostPanel";
```

and render it immediately after the element containing the existing claim button, passing the values that component already has in scope:

```tsx
      <BoostPanel chain={chain} launchId={launchId} poolAddress={poolAddress as `0x${string}`} symbol={symbol} />
```

- [ ] **Step 4: Typecheck, build, and check it in a browser**

```bash
cd frontend && npx tsc --noEmit && npm run build
```

Then start the preview with the Browser pane's `preview_start`, open `/robinhood/stake`, and confirm: the page renders, the panel is **absent** on mainnet (no `boostFactoryAddress` there yet), and the console has no errors. On testnet with a distributor created, confirm the panel appears and the fee split line updates as an amount is typed.

- [ ] **Step 5: Commit**

```bash
git add frontend/config/abis.ts frontend/components/stake/BoostPanel.tsx frontend/components/stake/StakingPanel.tsx
git commit -m "Stake page: bonus rewards panel with its own claim button"
```

---

### Task 10: Admin "Staking rewards" tab

**Files:**
- Modify: `frontend/app/admin/page.tsx` (add a fourth folder alongside Projects / Contracts / KYC)

**Interfaces:**
- Consumes: everything from Tasks 5, 7, 8, 9.
- Produces: `StakingRewardsFolder` component, rendered when `folder === "boost"`.

- [ ] **Step 1: Add the folder to the tab switch**

In `frontend/app/admin/page.tsx`, extend the `Folder` type and the tab list (around line 1226) with `{ key: "boost" as const, label: "📁 Staking Rewards" }`, and add the render branch alongside the existing ones:

```tsx
            ) : folder === "boost" ? (
              <StakingRewardsFolder auth={auth} onError={setError} />
```

- [ ] **Step 2: Write the folder component**

First make sure these are imported at the top of `frontend/app/admin/page.tsx` (add whichever are missing):

```typescript
import { useReadContract, useWriteContract } from "wagmi";
import { chains } from "@/config/chains";
import { boostDistributorFactoryAbi } from "@/config/abis";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
```

Then add the component, following the existing folder components' shape (they take `{ auth, onError }` and call `apiPost` with the signed admin payload):

```tsx
// ================= Folder 4: Staking boost rewards =================
//
// Per staking pool: create its BoostDistributor, see the unallocated budget,
// then compute an epoch and publish its merkle root. Computing and publishing
// are deliberately two steps — the computation is reviewable before it becomes
// binding on-chain.
function StakingRewardsFolder({ auth, onError }: { auth: { wallet: string; signature: string; timestamp: number }; onError: (msg: string) => void }) {
  const [projects, setProjects] = useState<{ id: number; name: string; symbol: string; staking_pool_address: string | null }[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  // The DISTRIBUTOR address, which is not the staking pool address — read it
  // from the factory's distributorOf(pool), or create one first.
  const [distributorAddress, setDistributorAddress] = useState("");
  const [token, setToken] = useState("");
  const [amount, setAmount] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [result, setResult] = useState<{ root: string; epochKey: number; allocationCount: number; totalAllocated: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const chainConfig = chains.find((c) => c.slug === "robinhood");
  const selectedPool = projects.find((p) => p.id === selected)?.staking_pool_address ?? null;
  const { writeContractAsync } = useWriteContract();

  // Whether this pool already has a distributor, straight from the factory —
  // the DB never learns about one, so the chain is the only source of truth.
  const { data: existingDistributor, refetch: refetchDistributor } = useReadContract({
    address: chainConfig?.boostFactoryAddress,
    abi: boostDistributorFactoryAbi,
    functionName: "distributorOf",
    args: selectedPool ? [selectedPool as `0x${string}`] : undefined,
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig?.boostFactoryAddress && selectedPool) },
  });

  // Keep the form's address in step with the chain, so the admin never has to
  // copy it by hand after creating one.
  useEffect(() => {
    if (existingDistributor && existingDistributor !== ZERO_ADDRESS) setDistributorAddress(existingDistributor as string);
  }, [existingDistributor]);

  async function createDistributor() {
    if (!chainConfig?.boostFactoryAddress || !selectedPool) return;
    try {
      await writeContractAsync({
        address: chainConfig.boostFactoryAddress,
        abi: boostDistributorFactoryAbi,
        functionName: "createDistributor",
        args: [selectedPool as `0x${string}`],
        chainId: chainConfig.chainId,
      });
      refetchDistributor();
    } catch (err: any) {
      onError(err?.shortMessage ?? "Could not create the distributor");
    }
  }

  useEffect(() => {
    (async () => {
      try {
        const data = await apiPost("/api/admin/projects", auth);
        setProjects(
          (data.projects ?? []).map((p: any) => ({
            id: p.id,
            name: p.name,
            symbol: p.symbol,
            staking_pool_address: p.fee_locker_positions?.staking_pool_address ?? null,
          }))
        );
      } catch (err: any) {
        onError(err?.message ?? "Failed to load projects");
      }
    })();
  }, [auth, onError]);

  async function computeEpoch() {
    if (selected === null) return;
    setBusy(true);
    setResult(null);
    try {
      const data = await apiPost("/api/admin/boost/compute-epoch", {
        ...auth,
        launchId: selected,
        distributorAddress,
        token,
        amount,
        startTime,
        endTime,
      });
      setResult(data);
    } catch (err: any) {
      onError(err?.message ?? "Epoch computation failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <h2 className="text-sm font-bold uppercase tracking-wide text-muted">Staking bonus rewards</h2>
      <Panel className="space-y-3">
        <select
          value={selected ?? ""}
          onChange={(e) => setSelected(Number(e.target.value) || null)}
          className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm"
        >
          <option value="" className="bg-black">Select a project…</option>
          {projects.filter((p) => p.staking_pool_address).map((p) => (
            <option key={p.id} value={p.id} className="bg-black">{p.symbol} — {p.name}</option>
          ))}
        </select>

        {selectedPool && (
          <div className="text-[11px] text-muted space-y-1">
            <div className="flex justify-between gap-2">
              <span>Staking pool</span>
              <span className="font-mono text-cream break-all">{selectedPool}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Distributor</span>
              <span className="font-mono text-cream break-all">
                {existingDistributor && existingDistributor !== ZERO_ADDRESS ? existingDistributor : "none yet"}
              </span>
            </div>
            {(!existingDistributor || existingDistributor === ZERO_ADDRESS) && (
              <button
                type="button"
                onClick={createDistributor}
                className="text-green hover:underline"
              >
                Create distributor for this pool
              </button>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <input value={distributorAddress} onChange={(e) => setDistributorAddress(e.target.value)} placeholder="Distributor address" className="bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
          <input value={token} onChange={(e) => setToken(e.target.value)} placeholder="Reward token address" className="bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
          <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount (wei)" className="bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
          <input type="datetime-local" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
          <input type="datetime-local" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
        </div>

        <Button onClick={computeEpoch} disabled={busy || selected === null}>
          {busy ? "Computing…" : "Compute epoch"}
        </Button>

        {result && (
          <div className="border-t border-line pt-3 text-xs space-y-1">
            <div className="flex justify-between"><span className="text-muted">Merkle root</span><span className="font-mono text-cream break-all">{result.root}</span></div>
            <div className="flex justify-between"><span className="text-muted">Wallets</span><span className="font-mono">{result.allocationCount}</span></div>
            <div className="flex justify-between"><span className="text-muted">Total allocated</span><span className="font-mono">{result.totalAllocated}</span></div>
            <p className="text-[11px] text-amber-400">
              Publish this root with publishEpoch on the distributor, then record the on-chain epoch id so stakers can claim.
            </p>
          </div>
        )}
      </Panel>
    </div>
  );
}
```

- [ ] **Step 3: Typecheck and build**

```bash
cd frontend && npx tsc --noEmit && npm run build
```

Expected: both clean. The panel itself sits behind the admin signature gate, so a browser check can only confirm the page loads and the tab appears.

- [ ] **Step 4: Commit**

```bash
git add frontend/app/admin/page.tsx
git commit -m "Admin: staking bonus rewards tab with epoch computation"
```

---

## Deliberately out of scope

Named here so nobody hunts for a task that does not exist:

- **Backfilling stake history from before Task 6 ships.** The spec marks it
  optional; the first epoch simply starts from when recording began. If a
  retroactive first epoch is wanted later, copy `indexer/src/backfillStakingRewards.ts`,
  including its rate-limit retry — the public Robinhood RPC 429s on bulk scans.
- **An admin list of published epochs with claim progress.** Publishing a root
  and recording its on-chain id is covered (the PATCH route in Task 7); a
  browse-and-monitor view would need another endpoint and is not required to
  run the feature.
- **Indexing the distributor's own events.** Boost funding and claims are
  visible on the explorer; no dashboard reads them yet.

## Deployment to mainnet (after testnet verification)

Not a task — a checklist to run once the flow has been exercised end to end on testnet:

1. `printf 'y\n' | npx hardhat ignition deploy ignition/modules/DeployBoostDistributor.ts --network robinhood --parameters ignition/parameters/robinhood.json`
2. Verify on the explorer.
3. Add `boostFactoryAddress` to the **mainnet** entry of both `frontend/config/chains.ts` and `indexer/src/config/chains.ts`.
4. Create a distributor per pool that should have a boost programme.
5. Rebuild and redeploy the frontend; restart the indexer so the new table is written.
