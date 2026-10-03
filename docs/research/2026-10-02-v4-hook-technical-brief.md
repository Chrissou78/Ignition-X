# HoodX V2 on Uniswap V4: technical brief

Date: 2026-10-02. Chain: Robinhood Chain mainnet (chain id 4663), blocks around 78.29M–78.30M.
Scope: how to build the V2 launchpad (one V4 pool per launch, one shared non-upgradeable hook). V1 (`contracts/LaunchFactory.sol`, `FeeLocker.sol`, `StakingPool.sol`, `CreatorFeeVault.sol`, Uniswap V3) stays as it is.

**Method.** Everything here was read-only:
- the npm tarballs of `@uniswap/v4-core@1.0.2`, `@uniswap/v4-periphery@1.0.3` and `@uniswap/universal-router@2.1.0`;
- this repo;
- `eth_call`, `eth_getCode`, `eth_getLogs` and `eth_getStorageAt` against `https://rpc.mainnet.chain.robinhood.com`;
- Sourcify and the Uniswap docs.

I also ran probes in a throw-away Hardhat 3 project in the session scratchpad: a real PoolManager on the local simulated network, and an **in-memory fork** of 4663. No transaction was sent to any real network and nothing was signed. The repo itself is unchanged apart from this file.

**Evidence labels**
- **[RPC]**: a live read on 4663.
- **[SRC]**: the npm package source.
- **[PROBE]**: a local Hardhat 3 run with the real v4-core PoolManager compiled from npm.
- **[FORK]**: a Hardhat EDR fork of 4663, local only.
- **[WEB]**: docs or Sourcify.
- **[REPO]**: this repository.

---

## 0. Decisions in one screen

| Topic | Recommendation |
|---|---|
| Packages | `@uniswap/v4-core@1.0.2` + `@uniswap/v4-periphery@1.0.3` from npm, not git. Add one root `remappings.txt` line so that our code and periphery's `BaseHook` resolve the **same** v4-core copy (§1.3). |
| Compiler | Add solc **0.8.26** (via-IR, `cancun`) next to 0.8.24/0.7.6. Pin V2 files to `pragma solidity 0.8.26;`. Hardhat picks the compiler per file, so V1 keeps compiling with 0.8.24 byte-for-byte. |
| Hook flags | `beforeInitialize`, `beforeAddLiquidity`, `beforeRemoveLiquidity`, `beforeSwap`, `afterSwap`, `beforeSwapReturnDelta`, `afterSwapReturnDelta`. That is **0x2ACC** in the low 14 address bits. Several live launchpad hooks on 4663 already use exactly this set (§3.1). |
| Fee custody | Per swap, `poolManager.mint(...)` ERC-6909 claims, **never `take()`**. `take()` reverts on the first-ever buy of a pair the PoolManager holds none of (verified, §3.5). Pay out later with a permissionless `unlock → burn → take`. |
| Partial fills | Revert any swap that did not fill its full specified amount when the hook charged on the specified side. Without this, users pay fees on volume that never traded (verified: −9.21 PAIR net on a failed exact-out sell, §3.6). |
| Real buyer | Do not trust `hookData`. For the whitelist exemption: (a) **best**, the factory executes the exempt buys itself inside the launch tx; (b) if exempt wallets must buy later, use `IMsgSender(sender).msgSender()` on an allowlist of routers. Both Universal Routers on 4663 return the real EOA (verified, §3.8). `tx.origin` works but is the weakest option. |
| Liquidity | Mint directly through `PoolManager.unlock → modifyLiquidity`, owned by the factory (or by the hook itself). No PositionManager NFT. `beforeRemoveLiquidity` always reverts. `beforeAddLiquidity` allows only the launch seed. |
| Hook deploy | CREATE2 through the canonical deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C`. It is on 4663 with the canonical code hash (verified, and deployment through it worked on the fork). Mine the salt in JS. |
| Time | Use `block.timestamp`, never `block.number`. On this Arbitrum-Orbit chain `block.number` is the **L1** block number (26,105,254 vs L2 78,304,768, verified). |
| Testing | 1) TS/mocha against a real PoolManager compiled from npm (verified). 2) Hardhat 3 Solidity tests using v4-core's `Deployers` (verified passing). 3) Hardhat EDR fork of 4663 against the deployed PoolManager, V4Quoter and Universal Router (verified). Anvil 1.8.1 is also installed. |

---

## 1. Toolchain

### 1.1 Versions and compiler pins [SRC]

| Package | Latest | Notes |
|---|---|---|
| `@uniswap/v4-core` | **1.0.2** (only 1.0.0–1.0.2 exist) | `foundry.toml`: `solc = "0.8.26"`, `via_ir = true`, `optimizer_runs = 44444444`, `evm_version = "cancun"`, `bytecode_hash = "none"`. |
| `@uniswap/v4-periphery` | **1.0.3** | Same solc and EVM. Per-file runs: `PositionManager.sol` 30,000, `PositionDescriptor.sol` 1. It bundles `lib/v4-core`, which is byte-identical to npm v4-core 1.0.2 (`diff -rq` showed no difference), plus `lib/permit2`. |
| `@uniswap/universal-router` | 2.1.0 | `^0.8.24`. Reference only. The deployed routers are used as-is (§2). |

Pragma census in `src/`:
- **v4-core**: only `PoolManager.sol` is pinned `0.8.26`. Everything a hook imports is `^0.8.0`, `^0.8.20` or `^0.8.24`. That includes `Hooks`, `IPoolManager`, `BalanceDelta`, `BeforeSwapDelta`, `Currency`, `StateLibrary`, `TickMath` and `TransientStateLibrary`.
- **periphery**: `PositionManager`, `V4Router`, `PositionDescriptor` and the WETH/wstETH hooks are pinned `0.8.26`. `BaseHook.sol` is `^0.8.0`, `HookMiner.sol` `^0.8.21`, `LiquidityAmounts.sol` `^0.8.0`, `IMsgSender.sol` `^0.8.0`.

So **a hook can technically compile with 0.8.24**. I did compile one: the first probe hook was 0.8.24. Only the PoolManager itself, which we need only in tests, requires 0.8.26.

**Transient storage.** It is required by the PoolManager: `Lock`, `CurrencyDelta`, `CurrencyReserves` and `NonzeroDeltaCount` use `tstore`/`tload` in assembly. That needs `evmVersion: "cancun"` and solc ≥ 0.8.24, both of which the repo already has.

Our hook does not need transient storage. If you want to pass state from `beforeSwap` to `afterSwap`, use assembly `tstore`/`tload`; the `transient` keyword needs ≥ 0.8.28. Recomputing is simpler: the timestamp and params are identical in both callbacks, and that is what the verified `LaunchHook` on 4663 does (§3.1).

Robinhood Chain runs the deployed PoolManager, so TSTORE/TLOAD work there. [RPC: `ArbSys(0x64).arbOSVersion() = 116`, i.e. ArbOS 60; `arbChainID() = 4663`]

**Recommendation: write V2 in 0.8.26.** It is the version Uniswap's audited code was built and tested with. Hardhat already chooses per root file: V1 files pin `0.8.24` and get 0.8.24, V2 files pin `0.8.26` and get 0.8.26. Shared `^0.8.x` dependencies such as OpenZeppelin are compiled in whichever job needs them, so no V1 bytecode changes.

### 1.2 Hardhat 3 multi-compiler config (verified with hardhat 3.10.0, the repo's installed version) [REPO][PROBE]

The repo uses `solidity.profiles.{default,production}.compilers = [0.8.24 viaIR cancun, 0.7.6]` (`hardhat.config.js`). Add to **both** profiles:

```js
{ version: "0.8.26", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun" } },
```

For tests only, add this at the `solidity` top level (sibling of `profiles`). This is where the schema puts it.

```js
npmFilesToBuild: [
  "@uniswap/v4-core/src/PoolManager.sol",
  "@uniswap/v4-core/src/test/PoolSwapTest.sol",
  "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol",
],
```

Optionally, per profile, compile PoolManager with Uniswap's own settings:

```js
overrides: {
  "@uniswap/v4-core/src/PoolManager.sol": { version: "0.8.26", settings: { optimizer: { enabled: true, runs: 44444444 }, viaIR: true, evmVersion: "cancun" } },
},
```

Two override-key formats did **not** match: `npm:@uniswap/v4-core/...` and `npm:@uniswap/v4-periphery@1.0.3/lib/...`. Only the plain `@uniswap/v4-core/src/PoolManager.sol` worked.
- With the override, PoolManager compiles to **24,050** runtime bytes. The deployed one is 24,009; the difference is the metadata, since Uniswap uses `bytecode_hash = none`.
- Without it you get 17,151 bytes at runs 200. That is fine for tests: same logic, different gas.
- Either way it is under the 24,576 EIP-170 limit, so `allowUnlimitedContractSize` is not needed.

No special via-IR or optimizer flags are needed for the hook itself. Use via-IR as the repo already does: v4 types are user-defined value types, and legacy codegen hits stack-too-deep quickly in hooks.

### 1.3 Importing: npm, plus one remapping (important) [PROBE]

- **npm, not git.** Run `npm i -D @uniswap/v4-core@1.0.2 @uniswap/v4-periphery@1.0.3`. Hardhat 3 reads every `remappings.txt` inside npm packages and scopes it to that package (`node_modules/hardhat/dist/src/internal/builtin-plugins/solidity/build-system/resolver/remapped-npm-packages-graph.js`). So periphery's internal `@uniswap/v4-core/=lib/v4-core/` keeps working. Git deps add nothing: both packages ship full sources, plus `lib/` with forge-std, solmate, OZ and permit2.
- **The trap I hit.**
  - Periphery's `BaseHook` imports `@uniswap/v4-core/...`, which resolves (inside periphery) to **periphery's bundled copy**.
  - Our own `import "@uniswap/v4-core/..."` resolves to the separate npm package.
  - Same file contents, different source units. The compile then fails with: `Invalid implicit conversion from contract IPoolManager to contract IPoolManager`.
  - **Fix**: create a project-root `remappings.txt`:
    ```
    @uniswap/v4-core/=node_modules/@uniswap/v4-periphery/lib/v4-core/
    forge-std/=node_modules/@uniswap/v4-periphery/lib/v4-core/lib/forge-std/src/
    ```
    The second line is only needed for Solidity tests. After that, everything compiled: a 0.8.24 hook, the 0.8.26 PoolManager, and the test routers.
  - The alternative is to vendor `BaseHook.sol` (MIT, about 200 lines) and import npm v4-core directly.
- **Licences.** Everything a hook imports is MIT: `Hooks`, `BalanceDelta`, `BeforeSwapDelta`, `Currency`, `StateLibrary`, `TickMath`, `IPoolManager`, `BaseHook`, `LiquidityAmounts`. `PoolManager.sol`, `Pool.sol` and `Position.sol` are BUSL-1.1, with change date the earlier of 2027-06-15 or a date Uniswap governance sets. We only compile those for tests.

---

## 2. Uniswap V4 as deployed on 4663 [RPC][WEB]

Uniswap's deployments page lists Robinhood Chain (`developers.uniswap.org/docs/protocols/v4/deployments`). Every address below was also read on-chain.

| Contract | Address | Code bytes | Reads |
|---|---|---|---|
| PoolManager | `0x8366a39CC670B4001A1121B8F6A443A643e40951` | 24,009 | `owner()` = `0x2BAD8182C09F50c8318d769245beA52C32Be46CD` (**an EOA**, 0 code bytes). `protocolFeeController()` = `0x6d0009504D129CF5002Dba61D9Ae8575AA79314c` (4,544 bytes, `owner()` = that same EOA). |
| PositionManager | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` (full form of the `0x58daec31…` entry in `frontend/config/chains.ts`) | 23,877 | `poolManager()` = PoolManager. `permit2()` = Permit2. `WETH9()` = `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` (the repo's `wethAddress`). `name()` = "Uniswap v4 Positions NFT". `symbol()` = "UNI-V4-POSM". `nextTokenId()` = 3,542,007. `tokenDescriptor()` = `0x9639443158E8C5efa35Bd45287bf2EFfd3D8dC06`. `msgSender()` = 0 outside a call. |
| PositionDescriptor | `0x9639443158E8C5efa35Bd45287bf2EFfd3D8dC06` | – | Listed by Uniswap docs, and returned by PositionManager's `tokenDescriptor()`. |
| StateView | `0xF3334192D15450CdD385c8B70e03f9A6bD9E673b` | 3,531 | `poolManager()` = PoolManager. |
| V4Quoter | `0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94` | 6,118 | `poolManager()` = PoolManager. On the fork its `quoteExactInputSingle` matched the real swap through our hook **to the wei** (86,518,515.941019725007009016 TKN for 0.1 ETH), so hook deltas quote correctly. [FORK] |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | 9,152 | `DOMAIN_SEPARATOR()` = `0x4486844…4fad`. |
| **Universal Router** (docs: "Universal Router") | **`0x8876789976dEcBfCbBbe364623C63652db8C0904`** | 24,546 | `execute(empty)` succeeds. `poolManager()` = PoolManager. `msgSender()` exists. **Busiest V4 caller**: 4,319 swaps across 297 pools in the last 6,000 blocks. |
| **Universal Router 2.1.2** (docs label) | **`0x204FAca1764B154221e35c0d20aBb3c525710498`** | 24,380 | Same checks pass. 372 swaps across 174 pools in the same window. |
| CREATE2 deployer (Arachnid) | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | 69 | keccak of the code = `0x2fa86add0aed31f3…`, the canonical runtime. |
| Safe singleton factory | `0x914d7Fec6aaC8cd542e72Bca78B30650d45643d7` | 69 | Same code as Arachnid. |
| CreateX | `0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed` | 11,838 | Present. Hardhat Ignition's `create2` strategy uses it (§4). |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` | 3,808 | Present. |

**Universal Router: where to find it.**
- `HoodXBumpBot` has no `.env` in the repo. `src/config.js:145` reads `V4_UNIVERSAL_ROUTER` from the environment, and `src/tools/discover-v4.js` finds the router by tallying `Swap` senders. I re-ran that method by hand: the top two senders that pass a behavioural `execute()` check are exactly the two routers above. The other high-volume senders are launchpad-specific routers without `execute`. One example is `0x6aa80DbBed9ae5aB45FbF61f9644faDA3b29326E`: 1,104 swaps across 358 pools.
- **Use `0x8876…0904` as the default router and allowlist both.**

**Protocol fee: it is live on this PoolManager.**
- **84 `ProtocolFeeUpdated` events in the last 20k blocks**, all on **hookless** pools. The setter tx goes from `0x523b8a0e…f463` to `0x0000ffffbe8efe702c8703ae3477ff5de3d319c0`.
- The values work out to about **25% of the LP fee, capped at the 1,000-pip (0.10%) maximum**. Examples: lpFee 100 → 25 pips, lpFee 500 → 125, lpFee 2,500 → 400, lpFee ≥ 4,000 → 1,000 (`0x3E83E8`).
- With **LP fee 0**, that formula gives 0 for our pools. But the controller **can** set up to 0.10% per direction on any pool at any time (`ProtocolFeeLibrary.MAX_PROTOCOL_FEE = 1000`, [SRC]). We cannot prevent it, so budget for it. It is charged on the swap input, on top of the hook fee.

**Other V4 hooks on 4663 (useful references)** [RPC][WEB]:
- **Pons V2** `PonsV2MemeHook` `0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044`: flags `0x2044` (beforeInitialize + afterSwap + afterSwapReturnDelta). It takes fees on the unspecified side, so **buys pay in the memecoin**. See `docs/research/2026-10-01-pons-token-creation.md`.
- **`LaunchHook`** `0x0310cFEbE1D7A69f2414f6595bBe9d17c5342aCc`: verified exact match on Sourcify, MIT, 0.8.26, via-IR, runs 200. Flags **`0x2ACC`**, the same set recommended here. Its design is described in §3.1.
- More hooks with low bits `0x2ACC` are live: `0x83Cb…2ACc`, `0x6d85…AaCC`, `0xC5Bc…e0cC`. A dynamic-fee hook `0x4e34…a544` (flags `0x2544`) launched 43 pools in 20k blocks.

---

## 3. Hook design

### 3.1 Permission flags and why each one is needed [SRC: `Hooks.sol`]

The low 14 bits of the hook address are the permission flags (`ALL_HOOK_MASK = (1<<14)-1`).

| Bit | Flag | Needed? | Why |
|---|---|---|---|
| 13 | `BEFORE_INITIALIZE` | **Yes** | Revert unless `sender == factory`. Without it, anyone who predicts the next token address could `initialize` our PoolKey `(token, pair, 0, 200, hook)` first at a hostile price. The factory's own `initialize` would then revert with `PoolAlreadyInitialized`: a launch DoS or price griefing. It also stops others attaching our hook to arbitrary pools. |
| 11 | `BEFORE_ADD_LIQUIDITY` | **Yes** | Revert for everyone except the launch seed. Third-party LPs earn nothing at fee 0, but blocking them keeps "one position per pool" a hard invariant. That simplifies accounting, analytics and audit reasoning. |
| 9 | `BEFORE_REMOVE_LIQUIDITY` | **Yes** | Revert **unconditionally**. This makes the lock a protocol-level fact, independent of who owns the position (§5). |
| 7, 6 | `BEFORE_SWAP`, `AFTER_SWAP` | **Yes** | The fee and tax logic. |
| 3, 2 | `BEFORE_SWAP_RETURNS_DELTA`, `AFTER_SWAP_RETURNS_DELTA` | **Yes** | Taking on the **specified** side is only possible in `beforeSwap`, and on the **unspecified** side only in `afterSwap` (§3.2). Fee in the pair token on all four swap shapes, plus a snipe tax in the launched token on both buy shapes, needs both. |
| 5 | `BEFORE_DONATE` | Optional | Donations to our locked position can never be collected, so a donor only loses money. It is harmless. Set it only if you want to block it outright. |
| others | – | No | Dynamic fee is not needed: LP fee is a static 0, and `beforeSwap` returns `lpFeeOverride = 0`. |

Mask: `0x2000 | 0x0800 | 0x0200 | 0x0080 | 0x0040 | 0x0008 | 0x0004` = **`0x2ACC`**.

`isValidHookAddress` rejects a `…RETURNS_DELTA` bit without its base bit. `BaseHook`'s constructor calls `Hooks.validateHookPermissions(this, getHookPermissions())`, so a wrongly mined address reverts at deployment.

**The `LaunchHook` reference (0x0310…2aCC).** Its source on Sourcify does, independently, most of what this brief recommends. Its own NatSpec describes it as gating pool creation to the factory, blocking all third-party adds and removes, owning one permanently locked single-sided position, and taking every fee in the quote currency as ERC-6909 minted to a FeeEscrow.

| Choice | Source lines |
|---|---|
| Factory-only `beforeInitialize` | 368–371 |
| `beforeAddLiquidity` / `beforeRemoveLiquidity` both `revert LiquidityLocked()`; its own seed is a self-call that skips the callback | 374–391 |
| Quote-side fee: `poolManager.mint(feeEscrow, …)` in `beforeSwap` when the quote is specified, `afterSwap` return delta otherwise | 393–474 |
| `PartialFillUnsupported` check | 575–586 |
| `ExactOutputDisabledDuringAntiSnipe` | – |
| Linear anti-snipe decay keyed on `block.timestamp` | 588–603 |
| A "launch buy context" so the factory's in-tx buy gets base-fee-only treatment | – |
| Deploy-then-`initialize(factory, escrow)` wiring, once, deployer-only | 201–211 |

Read it before writing ours. One difference: its anti-snipe surcharge is taken in the **quote** token. Our requirement takes it in the **launched** token.

### 3.2 Delta accounting: the rules [SRC: `PoolManager.swap`, `Hooks.beforeSwap` and `Hooks.afterSwap` (lines 248–315)]

**Sign convention.**
- `amountSpecified < 0` means exact input; `> 0` means exact output.
- "Specified" currency = input if exact-in, output if exact-out.
- A `BalanceDelta` for an account is positive when the PoolManager **owes** that account, and negative when the account owes the PoolManager.
- **A positive hook delta means the hook is credited: it takes value.**

**`beforeSwap`** returns `BeforeSwapDelta(specified, unspecified)` (upper and lower 128 bits).
- The PoolManager does `amountToSwap = amountSpecified + hookDeltaSpecified`.
- It reverts with `HookDeltaExceedsSwapAmount` if that flips exact-in into exact-out or the reverse.
- Exact-in: `−100 + 1 = −99`, so only 99 is swapped.
- Exact-out: `+100 + 1 = +101`, so the pool must output 101.
- The unspecified part is just carried forward.

**`afterSwap`** receives the **raw pool delta**, before the hook delta is applied, and returns one `int128`. That value is added to the unspecified hook delta.

**Combining.** The hook delta is mapped to currencies as follows:

`hookDelta = (amountSpecified < 0 == zeroForOne) ? (spec, unspec) : (unspec, spec)`

Then `callerDelta = poolDelta − hookDelta`. The hook gets `hookDelta` credited, and the caller (the router) pays or receives the rest.

**Consequence.** A fee on the specified currency must be taken in `beforeSwap`. A fee on the unspecified currency must be taken in `afterSwap`. `afterSwap` cannot touch the specified side.

### 3.3 The six cases (pair = the curated pair token; "fee" = 1% base plus 0–3% creator tax; "snipe" = buy-only tax in the launched token)

| Swap | Specified | Pair fee taken in | Hook return | Snipe tax (buys only) taken in |
|---|---|---|---|---|
| **Buy, exact-in** (pair → token) | pair (input) | `beforeSwap`, specified `+fee`, `fee = floor(amountIn·bps/1e4)`. The pool swaps `amountIn − fee`. | `toBeforeSwapDelta(+fee, 0)` | `afterSwap`, unspecified (token output) `+tax`, `tax = floor(out·s/1e4)` |
| **Buy, exact-out** | token (output) | `afterSwap`, unspecified (pair input) `+fee`, `fee = ceil(poolIn·bps/(1e4−bps))`, so the fee is `bps` of the gross input | returns `+fee` | `beforeSwap`, specified `+tax`, `tax = ceil(net·s/(1e4−s))`. The pool outputs `net + tax`. |
| **Sell, exact-in** (token → pair) | token (input) | `afterSwap`, unspecified (pair output) `+fee`, `fee = floor(poolOut·bps/1e4)` | returns `+fee` | – |
| **Sell, exact-out** | pair (output) | `beforeSwap`, specified `+fee`, `fee = ceil(net·bps/(1e4−bps))`. The pool outputs `net + fee`. | `toBeforeSwapDelta(+fee, 0)` | – |

The pair fee and the snipe tax always fall on **opposite** sides of a buy: one in `beforeSwap`, the other in `afterSwap`. So the two never compete for the same delta slot.

### 3.4 Worked example: real numbers [PROBE]

Setup:
- Probe hook `ProbeFeeHook` (Appendix A) with flags `0xCC`, mined at `0x3A10…00Cc` after 10,024 salts.
- A real PoolManager and `PoolSwapTest`.
- An 18-decimal "PAIR" standing in for ETH.
- The launched TKN, 1e27 wei, as one single-sided position over V1's ETH-calibrated range: [−206800, −46000] when TKN is currency0, or [46000, 206800] when it is currency1.
- Base fee 100 bps, so `bps = 100`.

| Swap | Caller net | Hook ERC-6909 credit | Check |
|---|---|---|---|
| Buy exact-in 1 PAIR | −1.000000000000000000 PAIR, +486,492,118.80 TKN | +0.01 PAIR | `beforeSwap` spec = +0.01e18, so `amountToSwap` = −0.99e18. Pool delta (−0.99, +486.49M); hook delta (+0.01, 0); caller (−1.00, +486.49M). |
| Buy exact-out 1,000,000 TKN | −0.004009502281503404 PAIR | +0.000040095022815035 PAIR | Pool input 0.003969407258688369; ceil(× 100/9900) = 0.000040095022815035. |
| Sell exact-in 1,000,000 TKN | +0.003929713186101485 PAIR | +0.000039694072586883 PAIR | Pool output 0.003969407258688368 × 1%. |
| Sell exact-out 0.1 PAIR | +0.1 PAIR, −26,828,002.62 TKN | +0.001010101010101011 PAIR | ceil(0.1 × 100/9900). The pool outputs 0.101010…. |
| Snipe 50%, buy exact-in 1 PAIR | +243,246,059.40 TKN | +0.01 PAIR, **+243,246,059.40 TKN** | Exactly half the output. |
| Snipe 50%, buy exact-out 1,000,000 TKN | +1,000,000 TKN, −0.008034671870363231 PAIR | +0.000080346718703633 PAIR, +1,000,000 TKN | The pool output 2M. |
| Snipe 99%, buy exact-out 1,000,000 TKN | +1,000,000 TKN, −0.501232863551053513 PAIR | +0.005012328635510536 PAIR, **+99,000,000 TKN** | The pool output 100× net. |
| Snipe 99%, buy exact-in 1 PAIR | +1,155,054.77 TKN | +0.01 PAIR, +114,350,422.58 TKN | – |

The same flows on the 4663 fork with **native ETH** as the pair work identically: currency id 0, settled with `msg.value`, hook claim 0.001 ETH on a 0.1 ETH buy. [FORK]

**What the 99% rows mean economically.** The sniper pays for, and moves the price by, the **gross** amount. The taxed tokens leave the pool for the fee wallet. So a sniped launch hands the platform wallet a large slice of supply (114M TKN for 1 ETH-equivalent here). See §9 for whether they should go to the fee wallet.

### 3.5 Taking and paying out funds [SRC][PROBE]

- **`take(currency, to, amount)`** debits the hook's delta and **transfers out of the PoolManager's own balance immediately**.
  - In `beforeSwap` of the first-ever buy of a pair token, the PoolManager may hold none of it: routers settle input *after* the swap.
  - Verified: on a fresh pair token with PoolManager balance 0, the first exact-in buy with `take()` **reverted** (`WrappedError 0x90bfb865`).
  - The same buy with `mint()` succeeded. Later buys with `take()` succeeded once the PoolManager held the token.
  - On mainnet USDG and the stock tokens may already sit in the PoolManager from other pools, but **never rely on it**.
  - `take()` also pushes tokens on every swap. A frozen or paused recipient (USDG and cbBTC can freeze, §8) or a reverting ETH recipient would then **brick swaps** on a non-upgradeable hook.
- **`mint(to, currency.toId(), amount)`** (ERC-6909) debits the hook's delta and mints a claim. No token moves. The hook's `+amount` hook delta then nets it to zero.
  - Gas was the same in the probe: about 142.0k vs 142.5k for a full `PoolSwapTest` swap.
  - **Use `mint`.** `LaunchHook` mints straight to its FeeEscrow (`mint(feeEscrow, …)`).
- **Payout (permissionless, no keeper).**
  1. `distribute(poolId)` / `claim()` calls `poolManager.unlock`.
  2. In `unlockCallback`: `poolManager.burn(holder, id, amt)`, which credits the delta, then `poolManager.take(currency, to, amt)`.
  3. For native ETH (id 0), `take` sends ETH by `call`, so recipients need `receive()` and the code must be reentrancy-safe.

Recommended layout:

| Bucket | Accrues as ERC-6909 to… | Released by |
|---|---|---|
| Platform 0.5% (constant) | the hook or a `FeeEscrow`, ledger `platform[currency]` | `sweepPlatform(currency)`: anyone may call, pays `feeWallet` |
| Destination 0.5% | stakers: the launch's `StakingPool` address directly; creator: the `CreatorVault`; buyback: the hook or a `BuybackBurner` ledger | the staking pool reads `pm.balanceOf(this, id)` and accounts the balance difference on every `stake`/`unstake`/`claim`, so there is no external call in the swap path and no keeper; the vault redeems on `claim()`; buyback runs on `executeBuyback(poolId)`, which anyone may call (§8) |
| Creator tax 0–3% | its own destination, same three options | same |
| Snipe tax (launched token) | platform ledger, in the token's currency id | `sweepPlatform(token)` |

Split the fee once and give the remainder to one bucket, so the sum always equals exactly what `beforeSwap` charged: `fee = gross·totalBps/1e4; platform = fee·50/totalBps; dest = fee·50/totalBps; creator = fee − platform − dest`. Computing each bucket separately from the gross can make the parts differ by 1 wei from the delta that was returned, and then accounting drifts.

CTO only changes **where future claims are minted**. That matches the one-way switch requirement and the out-of-scope note on clawbacks in `docs/superpowers/specs/2026-10-02-create-page-fee-modes-cto-design.md:134`.

### 3.6 Pitfalls, with evidence

1. **Partial fills charge fees on volume that never traded. MUST guard.**
   - Swaps stop early when the price limit is hit or liquidity runs out. The V4Router hard-codes `MIN_SQRT_PRICE+1` / `MAX_SQRT_PRICE−1` ([SRC] `V4Router._swap`), so through Uniswap routers this happens at **range exhaustion**. Other routers can pass any limit.
   - Verified, exact-out sell of 1,000 PAIR when the pool held about 0.889 PAIR: hook +10.1010 PAIR, caller **−9.2120 PAIR net and −459,664,116 TKN**. The user sold half the supply and *paid* for it.
   - Verified, exact-out sell of 0.01 PAIR at launch with no PAIR in the pool: the caller paid 0.000101 PAIR and received nothing.
   - Fix (as in `LaunchHook._requireFullSpecifiedFill`): in `afterSwap`, whenever a specified-side amount was taken, require `actualSpecified == amountSpecified + specifiedTaken`, otherwise `revert PartialFillUnsupported()`. Exact-in buys that would overrun the range need the same check, or the fee is charged on the unswapped remainder.
2. **Zero-liquidity price excursions.**
   - A sell before any buy finds no pair-side liquidity, and the price runs to the limit. Verified: `sqrtPriceX96` became `MAX_SQRT_PRICE − 1`, and the next sell reverted `PriceLimitAlreadyExceeded` (`0x7c9c6e8f`).
   - It is harmless economically: the next buy crosses the empty ticks for free and got the same output as on a clean pool, 486,492,118.80 TKN.
   - But it confuses indexers and charts. Optional fix: revert swaps whose unspecified output is 0.
3. **Rounding.** Round exact-in fees down (floor) and exact-out fees up (ceil), as in §3.3. Use `Math.mulDiv`, and `SafeCast.toInt128` on every returned delta. 1e27-wei supplies fit easily in int128 (max 1.7e38).
4. **Hook delta larger than the swap.** `beforeSwap` is bounded by the PoolManager (`HookDeltaExceedsSwapAmount`). The `afterSwap` unspecified return is **not** bounded. If it exceeds the output, the caller ends up owing the output currency and the router reverts. The rates are below 100% by construction; cap at `MAX_TOTAL_BPS < 10000` (`LaunchHook` uses 9,900).
5. **The hook's own swaps and liquidity changes skip all callbacks** (`msg.sender == address(self)` check, Hooks.sol:253 and :293).
   - Good: a buyback swap run by the hook pays **no** hook fee.
   - Good: a seed added by the hook itself skips its own `beforeAddLiquidity` revert.
   - But it also means the hook could remove its own position without its own guard. The lock then rests on "no code path passes a negative `liquidityDelta`". Keep that path out of the code, and have it audited.
6. **Reentrancy.** `BaseHook` enforces `onlyPoolManager`. `unlock` cannot be nested (`AlreadyUnlocked`). Keep the swap path free of external calls except `poolManager.mint` and, during the snipe window only, a staticcall to `IMsgSender(sender).msgSender()` on allowlisted routers. Pay out with pull only.
7. **Native ETH settlement.**
   - ERC-20: `sync(c)` → `transfer` → `settle()`.
   - Native: `settle{value: amt}()`. `sync(address(0))` only resets. A non-zero `msg.value` on an ERC-20 settle reverts `NonzeroNativeValue`.
   - ETH is always `currency0` (address 0), so for ETH pairs the launched token is always `currency1`: range `[46000, 206800]`, init at 206800, buys are `zeroForOne = true` (verified on the fork).
8. **Time.**
   - `block.number` on this chain is the **L1** block (EVM `NUMBER` = 26,105,254 while the RPC reported L2 block 78,304,768) [RPC].
   - The chain does about **9.93 blocks/s**, and **26 of the last 30 block pairs shared a timestamp**. A "3 s" window is therefore about 30 blocks, in whole-second steps.
   - Key the decay on `block.timestamp − launchTimestamp`.
   - Linear: t=0 → 99%, t=1 → 66%, t=2 → 33%, t≥3 → 0%. Pons's exponential form gives 99% / 6.18% / 0.19% / 0.
9. **Protocol fee** (§2): up to 0.1% on input, applied in `_swap` before `afterSwap`. Quotes include it; the UI's "total fee" should allow for it.
10. **Quoting.** The deployed V4Quoter simulates the real hook and returned the exact output [FORK], so no custom quoter is needed. Off-chain math that ignores the hook will be wrong.
11. **Exact-out buys during the snipe window** are supported (verified), but at 99% they need 100× gross output and hit range exhaustion sooner. `LaunchHook` simply reverts exact-out swaps during the window (`ExactOutputDisabledDuringAntiSnipe`). That is a fine simplification if the UI and routers default to exact-in.
12. **A hook revert freezes the pool forever** (it is non-upgradeable). Every path must be total: no division by zero, no unregistered-pool lookups. `beforeInitialize` guarantees every pool is registered. No push transfers.

### 3.7 State per pool (written once by the factory before `initialize`)

`PoolConfig { bool tokenIsCurrency0; uint40 launchTs; uint16 creatorTaxBps (≤300); uint8 baseDest; uint8 taxDest; bool ctoDone; address stakingPool; address creatorVault; address creator; }`

Plus `isExempt[poolId][wallet]` (≤10 entries) if option (b) of §3.8 is used.

Constants: `PLATFORM_BPS = 50`, `DEST_BPS = 50`, `MAX_CREATOR_TAX_BPS = 300`, `SNIPE_START_BPS = 9900`, `SNIPE_SECONDS = 3`, `MAX_LAUNCH_FEE = 0.05 ether`.

Owner (the Safe) may: `setFeeWallet`, add or disable pairs (in the factory, for new launches only), `cto(poolId)` (one-way: both destinations go to stakers, and `ctoDone` becomes true), manage the router allowlist, and set `launchFee ≤ cap`. Nothing else.

### 3.8 "Who is the real buyer?" Options and trade-offs [SRC][FORK]

On the fork I swapped through both deployed Universal Routers with `hookData = 0xdeadbeef`, using a hook that records what it can see. [FORK]

| Path | `sender` seen by hook | `IMsgSender(sender).msgSender()` | `tx.origin` |
|---|---|---|---|
| UR `0x8876…0904` | the router | **the EOA that called `execute`** | the EOA |
| UR 2.1.2 `0x204F…0498` | the router | **the EOA** | the EOA |
| `PoolSwapTest` (no `msgSender`) | the test router | call fails (try/catch → 0) | the EOA |

| Option | Spoofable? | Works with | Problems |
|---|---|---|---|
| **`hookData` carries the buyer** | **Yes, by anyone.** UR forwards user-supplied `hookData` verbatim. | Any router | Only safe if `sender` is **our own** router, which writes `abi.encode(msg.sender)` itself. That forces exempt wallets onto our router. |
| **Router allowlist + `IMsgSender.msgSender()`** | Only if an allowlisted router lies. UR's `msgSender()` is the `execute` caller held in transient storage (`Dispatcher.sol:46`, `_getLocker()`). | UR, V4Router-based routers, our router | Fail closed: unknown routers and aggregators get **no** exemption, so they are taxed. A Safe or smart wallet works when it is the `execute` caller. Costs one staticcall, only within the 3 s window and only on buys. An owner-added malicious router could exempt anyone, but the snipe tax goes to the platform, so the owner gains nothing. Alternatively fix the allowlist at deployment. |
| **`tx.origin`** | No, for the origin itself | Any router or bundler | Breaks for ERC-4337 accounts, where the origin is the bundler. Auditors flag it routinely. It exempts *everything* in a whitelisted EOA's transaction, including any contract it calls, so phishing a whitelisted wallet inside the window is exploitable. Acceptable only as a fallback. |
| **The factory does the exempt buys in the launch tx (recommended)** | No | – | Exempt iff `sender == factory` and `block.timestamp == launchTs`, with the factory as the only swapper in its own `unlockCallback`. There is no identity question at all. The creator funds the buys and outputs go to up to 10 declared wallets. |

In every option, **the snipe tax itself needs no identity**: everyone is taxed by default. Identity only matters for granting the exemption, so mistakes fail closed.

One limit applies to all options. The hook **cannot see the recipient**: the router takes the output and sends it anywhere. An exempt payer can buy for any number of recipients in one `execute` (several `V4_SWAP` commands or `TAKE` to others). "Up to 10 wallets" therefore limits who *pays*, not who *receives*. See §9.

---

## 4. Hook address mining and deployment [SRC][PROBE][FORK]

**How HookMiner works.** `v4-periphery/src/utils/HookMiner.sol`:
- For `salt = 0…160,443` it computes `address(keccak256(0xff ++ deployer ++ salt ++ keccak256(creationCode ++ constructorArgs)))[12:]`.
- It returns the first address whose `& 0x3FFF == flags` and that has no code.

For a 14-bit target the expected number of tries is 16,384. My JS loops found `0xCC` matches after 10,024, 12,005 and 44,760 salts, in well under a second. The `0x2ACC` target costs the same.

**Hardhat recipe.**
1. Build `initCode = HookArtifact.bytecode ++ abi.encode(constructorArgs)`.
2. Loop: `ethers.getCreate2Address(ARACHNID, salt, keccak256(initCode))` until `(BigInt(addr) & 0x3fffn) === 0x2accn` and `getCode(addr) === "0x"`.
3. Send one tx `{ to: 0x4e59…956C, data: salt ++ initCode }`.

Verified end to end on the 4663 fork: the hook was deployed at `0xA8AE…80Cc` (3,415 bytes), later `0x7b38…00Cc`.

**The deployer must be the same address used when mining.** Constructor args are part of the hash, so changing any argument changes the address.

**CreateX / Ignition `create2`.** CreateX exists on 4663, but it may rewrite the salt (it guards the salt by the caller and chain id depending on its first bytes). Its address formula therefore differs from `HookMiner.computeAddress`. Use Arachnid, or mine against CreateX's computed address explicitly.

**The hook ↔ factory cycle.** The hook needs `factory` for `beforeInitialize`; the factory needs `hook` for the PoolKey. Options:
- **(a)** `LaunchHook`-style. The hook stores `deployer = msg.sender`. A one-shot `initialize(factory)` is restricted to the deployer, sets `wired = true`, and every callback reverts `NotWired` until then. Wiring checks `factory.hook() == address(this)`. Deploy and wire in one script, back to back. Nothing can use the hook before wiring because `beforeInitialize` reverts.
- **(b)** The factory deploys the hook: `deployHook(bytes32 salt)`, once, owner-only, `new Hook{salt}(pm, address(this))`. Then `hook.factory` is a true immutable. But the hook's creation code lands inside the factory's runtime, which is a size problem (§8).

**Recommendation: (a).** It works with plain Arachnid CREATE2 from the deployer EOA, and the Safe takes ownership afterwards.

---

## 5. Minting the locked single-sided position [SRC][PROBE]

**Recommendation: directly through `PoolManager.unlock → modifyLiquidity`. No PositionManager NFT.**

| | PositionManager (`MINT_POSITION` + `SETTLE_PAIR`, NFT to a locker) | Direct `modifyLiquidity` (factory or hook is the owner) |
|---|---|---|
| Fees to collect | None: LP fee is 0, so the NFT's only value is visibility in the Uniswap UI | Same |
| Lock guarantee | Depends on the NFT holder having no `DECREASE_LIQUIDITY` path. The NFT is transferable if the locker allows it. | `beforeRemoveLiquidity` always reverts, so it holds **for everyone**. The owner contract also has no remove path. |
| Gas | NFT mint, `PositionInfo` storage, Permit2/approve path, descriptor | One `modifyLiquidity` plus settle |
| Dependencies | PositionManager + Permit2 + NFT receiver | PoolManager only |
| Indexing | `ModifyLiquidity` event plus NFT | `ModifyLiquidity` event (pool analytics and Dexscreener read PoolManager events) |

**Making removal impossible.**
1. `_beforeRemoveLiquidity` → `revert LiquidityLocked()`, unconditionally.
2. `_beforeAddLiquidity` → revert unless the seed is being placed. Either the factory is the sender and a transient "seeding" flag is set, or, if the hook seeds the position itself, revert always; self-calls skip the check (§3.6.5).
3. The owning contract has no function that passes a negative `liquidityDelta`.

**Seed mechanics** (verified in the probe):
- Inside `unlockCallback`: `modifyLiquidity(key, {tickLower, tickUpper, liquidityDelta: +L, salt: 0}, "")`. This returns a negative launched-token delta. Then `sync(token)`, `transfer(pm, owed)`, `settle()`.
- `L = LiquidityAmounts.getLiquidityForAmount0/1(sqrt(tickLower), sqrt(tickUpper), 1e27)`, using v4-periphery's MIT `LiquidityAmounts`.
- Rounding leaves dust unplaced (5,442 and 5,496 wei in the probes). Burn it; `LaunchToken` is `ERC20Burnable`.
- Assert the pair-side delta is 0 (`NotSingleSided` in `LaunchHook`).

**Ticks per pair (V1 cannot be copied as-is).**
- V1's constants (`LaunchFactory.sol:47-50`: −206800/−46000 and 46000/206800, spacing 200) are calibrated for an **18-decimal WETH** pair. They give a start price of about 1.0453e-9 ETH/token, i.e. a start FDV of about 1.045 ETH (about $2.8k at $2,695), and 4.2 ETH for about 80% sold.
- With a 6- or 8-decimal pair, or a $250 stock token, the same ticks give absurd prices. **Store `(tickLower, tickUpper, initTick)` per allowlisted pair**, computed for the token's sort order.
- For the same $2.8k start FDV and V1's 160,800-tick width:

| Pair | Decimals | Assumed price | Launched token is currency0: init = tickLower, tickUpper | Launched token is currency1: tickLower, init = tickUpper |
|---|---|---|---|---|
| ETH (native) | 18 | – | n/a (ETH is always currency0) | 46000 … **206800** (V1 values) |
| USDG `0x5fc5…d168` | 6 | $1 | −404200 … −243400 | 243400 … 404200 |
| cbBTC `0xcec1…0be4` | 8 | BTC $100k (assumed) | −473400 … −312600 | 312600 … 473400 |
| A tokenized stock | 18 | $250 (assumed) | −183200 … −22400 | 22400 … 183200 |

  All are inside ±887,272 and multiples of 200. Re-peg them by owner action for new launches only, as V1's `setBondingCurveTicks` does. Bound them: fixed width, `initTick` at the edge.

---

## 6. Creator's first buy in the launch transaction

The factory implements `IUnlockCallback`. Sketch:

```
createToken(params) payable nonReentrant:
  anti-spam (V1 rules), take launchFee (≤ 0.05 ETH cap) → feeWallet (or accrue, pull)
  token = new LaunchToken{salt}(…)                 // 1e27 minted to factory
  key   = PoolKey(sort(token, pair), fee 0, tickSpacing 200, hook)
  dests = deploy StakingPool / CreatorVault clones (EIP-1167)
  hook.registerPool(key, cfg{launchTs: block.timestamp, …})   // onlyFactory
  poolManager.initialize(key, sqrtAt(initTick))    // no unlock needed; beforeInitialize: sender == factory
  poolManager.unlock(abi.encode(SEED_AND_BUY, key, L, firstBuy, minOut, recipients[]))
  refund excess ETH; emit events

unlockCallback(data) onlyPoolManager:
  modifyLiquidity(+L) ; sync(token) ; token.transfer(pm, owed) ; settle()      // seed
  if firstBuy > 0:
     d = swap(key, {zeroForOne: pairIsC0, amountSpecified: -firstBuy, sqrtPriceLimitX96: MIN+1 / MAX-1}, "")
     // hook: sender == factory && block.timestamp == launchTs → base fee charged, snipe tax skipped
     require(tokenOut >= minOut)
     settle the pair: native → settle{value: firstBuy}() ; ERC-20 → pulled from creator earlier, then sync / transfer / settle
     take(token, creator, tokenOut)
  for each declared team wallet (option (d) in §3.8): same swap → take(token, wallet_i, out_i)
  burn the token dust; return
```

Notes:
- `initialize` is not `onlyWhenUnlocked` in v4-core, so it can be called before `unlock`.
- For ERC-20 pairs the creator approves the factory and the factory `transferFrom`s first. Never pull inside the callback from an arbitrary address.
- `LaunchHook` handles the same case with a "launch-buy context": ARMED, then EXECUTING, then CONSUMED. Exactly one swap, exact-in only, must output tokens. This is worth copying so the exemption cannot be reused by any other swap from the factory.

---

## 7. Testing

**7.1 Local, with a real PoolManager (verified).**
- Compile the PoolManager, `PoolSwapTest` and `PoolModifyLiquidityTest` through `npmFilesToBuild` (§1.2). In TS/mocha, `ethers.deployContract("PoolManager", [owner])`.
- Deploy the hook at a flagged address. Either use a 20-line `Create2Deployer` contract and mine in JS (as in the probe), or etch: deploy anywhere with address validation disabled in a test subclass, then `hardhat_setCode` at the flagged address. BaseHook's `validateHookAddress` is `virtual` precisely for this.
- The repo's current tests use V3 **mocks** (`test/LaunchFactory.stress.test.ts:16-20`). V2 can and should test against the real PoolManager.

**7.2 Hardhat 3 Solidity tests with v4-core's `Deployers` (verified).**
- `contract T is Test, Deployers { … }`, with `forge-std` remapped to periphery's bundled copy (§1.3).
- `deployFreshManagerAndRouters()`, `deployMintAndApprove2Currencies()`, `deployCodeTo("ProbeFeeHook.sol:ProbeFeeHook", abi.encode(manager), flaggedAddr)`, `initPool(c0, c1, hook, 0, 60, SQRT_PRICE_1_1)`, then `swap(...)`.
- `npx hardhat test solidity` passed (1 passing). Use the six-argument `initPool` with an explicit tick spacing: the five-argument form derives spacing from the fee and fails with `TickSpacingTooSmall(0)` for fee 0.
- Good for fuzzing the fee math (`forge`-style `testFuzz_`).

**7.3 Fork of 4663 (verified).**

```js
chainDescriptors: { 4663: { name: "Robinhood Chain", chainType: "generic", hardforkHistory: { cancun: { blockNumber: 0 } } } },
networks: { rhfork: { type: "edr-simulated", chainType: "generic", hardfork: "cancun",
            forking: { url: "https://rpc.mainnet.chain.robinhood.com" /*, blockNumber: … pin for determinism */ } } },
```

- Without `hardforkHistory`, EDR fails with "No known hardfork for execution on historical block … chain with id 4663". The repo's existing `chainDescriptors[4663]` (`hardhat.config.js`) only has `blockExplorers`, so add `chainType` and `hardforkHistory` there.
- The fork reports chain id 31337 unless you set `chainId: 4663` on the network.
- What worked on the fork: read the real PoolManager (24,009 bytes, `owner()`); deploy the hook through Arachnid; initialize, seed and swap an ETH pool; quote through the real V4Quoter; and swap through both real Universal Routers (`execute(0x10, …)` with actions `SWAP_EXACT_IN_SINGLE (0x06)`, `SETTLE (0x0b, payerIsUser=false)`, `TAKE_ALL (0x0f)`).
- **Correction (2026-10-03, V2 Task 6 fork tests):** both deployed Universal Routers decode the **newer six-field** `ExactInputSingleParams` — `(PoolKey, zeroForOne, amountIn, amountOutMinimum, uint256 minHopPriceX36, bytes hookData)` (v4-periphery main; `minHopPriceX36 = 0` disables the per-hop check) — not the five-field struct of npm v4-periphery 1.0.3. The same applies to `ExactOutputSingleParams`, and the multi-hop structs take `uint256[] minHopPriceX36`. Encoded the 1.0.3 way, the router reads hookData's length from `currency0`: ETH pools (currency0 = 0) go through by accident, which is why the probe above "worked"; ERC-20 pairs such as USDG revert with empty data. Every frontend, bot and script must encode the six-field form. Working encoding: `v2/test/fork/rhMainnet.fork.test.ts`.
- **The public RPC is pruned:** it serves state for only the last ~6,200 blocks (10–17 minutes). Pin a block close to the head at run time (`RH_FORK_BLOCK` in `v2/hardhat.config.js`); EDR's local cache then makes re-runs deterministic.
- Real USDG/cbBTC balances: `hardhat_impersonateAccount` on a holder found through `Transfer` logs, or `hardhat_setStorageAt` on the balance slot. Both are proxies (§8), so find the slot in the implementation's layout.
- Pin `blockNumber`: the public RPC is not an archive guarantee and tests must be reproducible.
- **Anvil** is installed (`anvil 1.8.1`, `forge 1.8.1` at `~/.foundry/bin`). `anvil --fork-url https://rpc.mainnet.chain.robinhood.com --chain-id 4663` plus a Hardhat `http` network pointing at it is an alternative. EDR forking already works, so anvil is optional. Forge could also run v4-core's own test suite if wanted.

---

## 8. Gas, size and audit-relevant risks

**Size.**
- V1 `LaunchFactory` is already **23,891 / 24,576** runtime bytes [REPO artifacts]. V2's factory cannot also embed the `LaunchToken`, StakingPool and vault creation code plus the V4 settlement logic.
- Split it: `TokenDeployer` (CREATE2 of `LaunchToken`, 8,321 init bytes), `EIP-1167` clones for `StakingPoolV2`, `CreatorVaultV2` and `BuybackBurner` (initializer, not constructor immutables), and a slim `LaunchFactoryV2`.
- The probe hook is 3.4–3.8 KB. A production hook with configs, a router allowlist, payout and buyback logic should stay well under 24 KB, but measure it with the repo's `@solidstate/hardhat-contract-sizer`.

**Gas.**
- A full `PoolSwapTest` swap through the probe hook cost about **142k gas** [PROBE]. Expect the production hook to add roughly 25–45k over a hookless pool: two hook calls, config SLOADs, 1–2 ERC-6909 mints. This is an estimate; measure it.
- Arbitrum gas also prices L1 calldata.
- The launch tx deploys a token (strings plus metadata), two clones, `initialize`, a seed and an optional buy: budget about 2–4M gas and measure on the fork.

**Pair-token issuer risk** [RPC][WEB]:

| Token | Code facts | Risk |
|---|---|---|
| USDG `0x5fc5…d168` | ERC-1967 proxy, impl `0x68184c44…6f8f` (Sourcify: `USDG`, 0.8.28). Role-based (`getRoleAdmin`). `owner()` = `0xcFA0…4C6F`. 6 decimals. | Paxos-style admin powers |
| cbBTC `0xcec1…0be4` | ERC-1967 proxy, impl `0x3b54…c71e`, with `pause()`, `paused()`, `freeze(address)`, `isFrozen(address)` selectors in the bytecode. `owner()` = `0xf09A…5E13`. 8 decimals. | Can freeze or pause |
| TSLA (and other "• Robinhood Token") `0x322f…3b2d` | **BeaconProxy** (Sourcify exact match, 0.8.33) with immutable beacon `0xe10b6f6b…1b00`. 18 decimals. | The issuer can upgrade token behaviour |

If an issuer freezes the PoolManager, every pool in that pair halts. If it freezes our hook, escrow or staking pool, only payouts halt; that is why pull-based payouts matter. Never allowlist rebasing or fee-on-transfer tokens: V4 settles by balance difference.

**Audit checklist.**
1. Delta signs and the full-fill check on all six cases (§3.3), plus fuzzing of the fee formulas against the quoter.
2. A hook that can never revert on a registered pool, and no pushes in the swap path.
3. ERC-6909 ledger: the sum of buckets equals the minted claims, with no double redemption.
4. The `beforeInitialize`, `beforeAddLiquidity` and `beforeRemoveLiquidity` gates, and the absence of any negative-liquidity path.
5. The exemption gate (sender, router allowlist, launch-buy context) cannot be reused outside the launch.
6. Permissionless buyback MEV. An attacker can push the price up, trigger the buyback, then sell. Mitigations: run the buyback as the **hook** (fee-free self-call), cap the size per call, rate-limit per second, and set a `sqrtPriceLimitX96` within X% of a reference price the hook records at the first swap of each new `block.timestamp`.
7. Owner powers are exactly the list in §3.7. No `renounceOwnership`; use `Ownable2Step` with the Safe.
8. One-shot wiring (§4a) cannot be front-run: deployer-only, and atomic in the deploy script.
9. CTO is one-way and only redirects future mints.
10. Arbitrum time semantics (§3.6.8).
11. Uniswap's protocol fee, up to 0.1% (§2).
12. The PoolManager's owner and fee controller are currently held by an EOA (`0x2BAD…46CD`). That is outside our control, but disclose it.

---

## 9. Requirements that are impossible or unsafe as stated, and safer alternatives

1. **"Up to 10 whitelisted wallets exempt from the snipe tax."**
   - A hook cannot see recipients. An exempt payer can route an untaxed buy to unlimited recipients in one Universal Router `execute`. Identity behind a router is also only provable for allowlisted routers.
   - This is exactly the mechanism behind the Pons exemption-bundle ring ($12–18M extracted; see `docs/research/2026-10-01-pons-token-creation.md` §11).
   - **Safer**: perform all exempt buys **inside the launch tx, executed by the factory**, outputs to ≤10 declared wallets (option (d) in §3.8). Add a hard cap on total exempt output, for example ≤10–20% of supply, and optionally a short lock or vesting for exempt allocations.
   - If post-launch exempt buys are kept, use the router allowlist plus `msgSender()` (fail closed), **not** `hookData` and not bare `tx.origin`, and cap cumulative exempt output per pool during the window.
2. **"Creator's first buy, uncapped and exempt."** With V1's calibration, about 4.2 ETH buys about 80% of supply atomically at the launch price. Nothing technical stops it, but it recreates the insider-launch problem. **Safer**: cap it (for example ≤10–20% of supply) or vest it, and show it on the token page.
3. **"Snipe tax sent to the platform fee wallet."** It works, but the fee wallet becomes a top holder of many launched tokens: 114M of 1B TKN from a single 1-unit buy at 99% in the probe. That is a dumping and optics problem. **Safer**: burn the snipe tax (`LaunchToken.burn`) or send it to that launch's stakers. Note that this is a business decision.
4. **"The hook charges on every swap."**
   - It charges every swap **in our pool**. The token is a plain ERC-20, so anyone can create a hookless V2/V3/V4 pool for it and trade fee-free once they hold tokens. That cannot be prevented without transfer restrictions, which the requirements exclude.
   - Also, hook-initiated swaps (buyback) are fee-free by design (§3.6.5).
   - Uniswap's protocol fee (≤0.1%) can be layered on top by a third party.
5. **"Fixed range mirroring V1" across pair tokens.** V1's ticks are ETH-specific (§5). Store a per-pair range in the allowlist.
6. **Fee on exact-output swaps "in both directions".** It works (verified), but only together with the full-fill revert (§3.6.1). Without it users are overcharged on partial fills. Optionally disable exact-output buys during the 3 s window.
7. **"Permissionless buy-back-and-burn, no keeper."**
   - Permissionless execution is sandwichable (§8, item 6). Bound it with a per-call cap plus a price limit against a stored per-second reference price.
   - Without a keeper, funds accrue until someone calls. The frontend can append `executeBuyback(poolId)` to user transactions such as claims.
8. **Snipe decay "over 3 seconds".** It can only be resolved per whole second (about 10 blocks per timestamp), and is keyed on the sequencer's timestamp. This is fine, but document it as 99 → 66 → 33 → 0 per second, not a smooth curve, and never use `block.number` (L1) for it.
9. **"Owner can set the fee wallet but never change the 0.5% share or tax caps."** This is fully achievable with `constant`s. Make the fee wallet a pull destination, so a bad address only blocks the platform's own sweeps and never swaps.

---

## Appendix A: probe hook (research only, not production code)

Compiled with 0.8.26 against periphery-bundled v4-core and verified by the numbers in §3.4. It accrues as ERC-6909 claims to itself. The `useTake` toggle, `lastSender`/`lastMsgSender`/`lastOrigin` recording and the setters were added only for §3.5 and §3.8.

```solidity
function _beforeSwap(address sender, PoolKey calldata key, SwapParams calldata p, bytes calldata)
    internal override returns (bytes4, BeforeSwapDelta, uint24)
{
    bool exactIn = p.amountSpecified < 0;
    Currency input  = p.zeroForOne ? key.currency0 : key.currency1;
    Currency output = p.zeroForOne ? key.currency1 : key.currency0;
    bool isBuy = input == pair;
    uint256 take;
    if (exactIn && isBuy) {                          // specified = pair input
        take = uint256(-p.amountSpecified) * feeBps / 10_000;           _accrue(pair, take);
    } else if (!exactIn && !isBuy) {                 // specified = pair output
        take = _ceilDiv(uint256(p.amountSpecified) * feeBps, 10_000 - feeBps); _accrue(pair, take);
    } else if (!exactIn && isBuy && snipeBps > 0) {  // specified = launched-token output
        take = _ceilDiv(uint256(p.amountSpecified) * snipeBps, 10_000 - snipeBps); _accrue(output, take);
    }
    return (this.beforeSwap.selector, toBeforeSwapDelta(int128(int256(take)), 0), 0);
}

function _afterSwap(address, PoolKey calldata key, SwapParams calldata p, BalanceDelta d, bytes calldata)
    internal override returns (bytes4, int128)
{
    bool exactIn = p.amountSpecified < 0;
    Currency input  = p.zeroForOne ? key.currency0 : key.currency1;
    Currency output = p.zeroForOne ? key.currency1 : key.currency0;
    bool isBuy = input == pair;
    int128 unspec = (p.zeroForOne == exactIn) ? d.amount1() : d.amount0();   // raw pool delta
    uint256 take;
    if (exactIn && !isBuy) {                          // unspecified = pair output (+)
        take = uint256(int256(unspec)) * feeBps / 10_000;               _accrue(pair, take);
    } else if (!exactIn && isBuy) {                   // unspecified = pair input (-)
        take = _ceilDiv(uint256(int256(-unspec)) * feeBps, 10_000 - feeBps); _accrue(pair, take);
    } else if (exactIn && isBuy && snipeBps > 0) {    // unspecified = launched-token output (+)
        take = uint256(int256(unspec)) * snipeBps / 10_000;             _accrue(output, take);
    }
    return (this.afterSwap.selector, int128(int256(take)));
}

function _accrue(Currency c, uint256 amt) private {
    if (amt > 0) poolManager.mint(address(this), c.toId(), amt);   // NOT take(): see §3.5
}
```

It deliberately **omits** the full-fill check, which is how §3.6.1 was demonstrated. Production code must add it, plus `SafeCast`, `mulDiv`, the fee split, per-pool config, the exemption gate and the liquidity gates.

Probe files (session scratchpad, not in the repo): `…/scratchpad/hh/{hardhat.config.js, remappings.txt, contracts/ProbeFeeHook.sol, contracts/Probe.sol, scripts/probe.js, scripts/probe-take.js, scripts/probe-fork.js, test/V4Deployers.t.sol}`.

## Appendix B: raw RPC results (4663, 2026-10-02)

- `eth_chainId` = 4663. Head about 78,286,810 → 78,304,768 during the session.
- ArbSys: `arbBlockNumber()` = 78,289,291. `arbChainID()` = 4663. `arbOSVersion()` = 116.
- Latest block fields include `l1BlockNumber` (0x18e5525), `sendCount` and `sendRoot` (Nitro).
- Opcodes: EVM `NUMBER` = 26,105,254 while L2 block = 78,304,768. `TIMESTAMP` = 1,790,951,524.
- Block rate: 9.93 blocks/s over 100k blocks. 26 of 30 consecutive pairs shared a timestamp.
- Code sizes and code hashes: §2 table.
- Swap-sender tally, last 6,000 blocks:

| Address | Swaps | Pools | Notes |
|---|---|---|---|
| `0x6aa80DbB…326E` | 1,104 | 358 | no `execute` |
| `0x8F10B468…f996` | 762 | 298 | `execute` reverts |
| `0x88767899…0904` | 4,319 | 297 | `execute` OK, `poolManager` ✓ |
| `0x204FAca1…0498` | 372 | 174 | `execute` OK, `poolManager` ✓ |

- Initialize logs: Pons hook `0xE5e7…e044` flags `0x2044`. LaunchHook `0x0310…2aCC` flags `0x2ACC`. `0x4e34…a544` flags `0x2544` with dynamic fee `0x800000`.
- Protocol fee: 84 `ProtocolFeeUpdated` events in 20k blocks. `getSlot0().protocolFee` was 0 on 11 of 12 recent pools; the other had 1,638,800 (`0x190190`, 400 pips per direction).

## Sources

- npm: https://www.npmjs.com/package/@uniswap/v4-core (1.0.2), https://www.npmjs.com/package/@uniswap/v4-periphery (1.0.3), https://www.npmjs.com/package/@uniswap/universal-router (2.1.0). Files cited:

  | Package | Files |
  |---|---|
  | `v4-core` | `src/libraries/Hooks.sol`, `src/PoolManager.sol`, `src/libraries/Pool.sol`, `src/libraries/ProtocolFeeLibrary.sol`, `test/utils/Deployers.sol`, `foundry.toml` |
  | `v4-periphery` | `src/utils/BaseHook.sol`, `src/utils/HookMiner.sol`, `src/interfaces/IMsgSender.sol`, `src/V4Router.sol`, `src/base/BaseActionsRouter.sol`, `src/libraries/Actions.sol`, `src/libraries/LiquidityAmounts.sol`, `foundry.toml`, `remappings.txt` |
  | `universal-router` | `contracts/base/Dispatcher.sol`, `contracts/modules/uniswap/v4/V4SwapRouter.sol`, `contracts/modules/Permit2Payments.sol` |

- Uniswap v4 deployments (Robinhood Chain section): https://developers.uniswap.org/docs/protocols/v4/deployments
- Sourcify (chain 4663): https://sourcify.dev/server/v2/contract/4663/0x0310cFEbE1D7A69f2414f6595bBe9d17c5342aCc (LaunchHook), https://sourcify.dev/server/v2/contract/4663/0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044 (PonsV2MemeHook), https://sourcify.dev/server/v2/contract/4663/0x68184c449e1a8f34fa18d289737129fd27b66f8f (USDG impl), https://sourcify.dev/server/v2/contract/4663/0x322f0929c4625ed5bad873c95208d54e1c003b2d (TSLA BeaconProxy)
- Hardhat 3.10.0 source: `node_modules/hardhat/dist/src/internal/builtin-plugins/solidity/{config.js, build-system/solc-config-selection.js, build-system/resolver/remapped-npm-packages-graph.js}` and `network-manager/type-extensions/config.d.ts`
- Repo: `hardhat.config.js`, `package.json`, `contracts/LaunchFactory.sol` (ticks lines 47–50, flow 183–341), `contracts/LaunchToken.sol`, `contracts/StakingPool.sol`, `contracts/FeeLocker.sol`, `contracts/CreatorFeeVault.sol`, `frontend/config/chains.ts:117-127`, `test/LaunchFactory.stress.test.ts`, `docs/research/2026-10-01-pons-token-creation.md`, `docs/superpowers/specs/2026-10-02-create-page-fee-modes-cto-design.md`
- HoodXBumpBot: `D:\Sermium\HoodX\HoodXBumpBot\src\config.js:145`, `src\tools\discover-v4.js`, `src\chain\v4router.js`
- RPC: https://rpc.mainnet.chain.robinhood.com (all reads in Appendix B)
