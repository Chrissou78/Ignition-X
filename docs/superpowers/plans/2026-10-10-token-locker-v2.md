# TokenLocker V2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One new locker contract for every new lock (V1 and V2 tokens, plain and vesting locks, V3 and V4 LP-position locks) that stakes only into genuine V1 or V2 staking pools, plus its deployment, indexing and lock-page support.

**Architecture:** `TokenLockerV2.sol` in the `v2/` Hardhat project ports the current locker's rules and adds a built-in pool layer: a token's pool is found by the contract (V1, via the V1 factory) or proven genuine (V2, an exact clone of our StakingPoolV2 implementation staking that token), and yield is tracked per reward currency (V1: WETH + token; V2: the pair currency, native ETH included). The indexer writes both lockers into `token_locks` (new `locker` column), and the lock page sends new locks to V2 while still managing V1 locks.

**Tech Stack:** Solidity 0.8.26 (viaIR, cancun), OpenZeppelin 5.6.1, Uniswap v4-core 1.0.2 types, Hardhat 3.18 (mocha + ethers), TypeScript (tsx), viem 2.55 (indexer), Next.js 15 + wagmi 2 (frontend), Supabase/Postgres.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-10-10-token-locker-v2-design.md` (approved 2026-10-10).
- `LOCK_FEE` = `0.001 ether` per lock or per vesting schedule, constant; `FEE_BPS` = `1000` (10% of yield only), constant. Principal is never charged.
- `MAX_TRANCHES` = `60`.
- Owner: the Safe `0x72388d2b7ABaC743107a3251C6652B9d49C215C4` via Ownable2Step; `renounceOwnership` reverts; the owner's only power is `setFeeRecipient`.
- Not upgradeable. No pause, no rescue of locked funds.
- Mainnet constructor addresses: V1 factory `0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a`; V2 factory `0xd3D4ba9673Dea4c871361a305455EE128486Da7e`; StakingPoolV2 implementation `0xfdf045aeC907f04E181890042C671af5781314a0`; WETH `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73`; V3 NonfungiblePositionManager `0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3`; V4 PositionManager `0x58daec3116aae6D93017bAAea7749052E8a04fA7`; fee wallet = the Safe.
- Current locker (stays untouched): `0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF`.
- No mainnet transaction and no production database change without the operator's explicit go-ahead; migrations are run by the operator.
- Commit on branch `ignitionx` only, path-limited (`git commit -- <paths>`), never `git add -A`. Never stage: `types/ethers-contracts/**`, `scripts/LaunchToken.standard-input.json`, `scripts/MSIMP-constructor-args.txt`, `frontend/tsconfig.tsbuildinfo`, `docs/superpowers/specs/2026-09-18-perp-platform-design.md`, `.superpowers/**`, `frontend/.env.local`.
- Verification uses the **production** build profile (`--build-profile production`).
- V2 tests run from `v2/`: `npx hardhat test <file>`; the fork suite with `--network rhfork` and `RH_FORK_BLOCK` set to a block from the last few minutes (the public RPC is pruned).

---

## File Structure

| File | Responsibility |
|---|---|
| `v2/contracts/TokenLockerV2.sol` (create) | The locker. |
| `v2/contracts/test/MockWETH9.sol` (create) | WETH with `deposit()` for the ETH→WETH fallback. |
| `v2/contracts/test/MockV1StakingPool.sol` (create) | V1 `StakingPool` shape: WETH + token rewards, `claim` reverts when empty. |
| `v2/contracts/test/MockV1LockFactory.sol` (create) | `stakingPoolOf(token)`. |
| `v2/contracts/test/MockLockerEscrow.sol` (create) | The escrow a real StakingPoolV2 clone needs: `distributeStakers`, `pending`, `feeWallet`, and `pay` to fund rewards. |
| `v2/contracts/test/LockerCaller.sol` (create) | A contract owner that can refuse ETH, to test the WETH fallback. |
| `v2/contracts/test/MockV3PositionManager.sol` (create) | ERC-721 positions with `collect`. |
| `v2/contracts/test/MockV4PositionManager.sol` (create) | ERC-721 positions with `getPoolAndPositionInfo` and `modifyLiquidities` (DECREASE_LIQUIDITY(0) + TAKE_PAIR). |
| `v2/test/helpers/locker.ts` (create) | The shared fixture. |
| `v2/test/tokenLockerV2.core.test.ts` (create) | Fees, admin, plain locks, vesting. |
| `v2/test/tokenLockerV2.pools.test.ts` (create) | Pool selection, staking, yield, payouts, failure tolerance. |
| `v2/test/tokenLockerV2.positions.test.ts` (create) | V3/V4 position locks. |
| `v2/test/fork/tokenLockerV2.fork.test.ts` (create) | Rehearsal against mainnet state. |
| `v2/scripts/deployLocker.ts` (create) | Deploy + ownership handover start + record. |
| `v2/scripts/lib/locker.ts` (create) | Locker constructor args per chain, record type, checks. |
| `v2/scripts/deployed-locker.robinhood.json` (created by the deploy) | The mainnet record. |
| `v2/README-deploy.md` (modify) | "TokenLocker V2" section. |
| `scripts/gen-v2-abis.mjs` (modify) | Add `tokenLockerV2` ABI and the locker address to the generated files. |
| `indexer/migrations/2026-10-10-token-locker-v2.sql` (create) | `locker`, new unique key, `rewards_claimed`. |
| `indexer/src/v2/lockerRows.ts` (create) | Pure event → row mapping for V2 locker events. |
| `indexer/src/v2/lockerRows.test.ts` (create) | Its tests. |
| `indexer/src/indexer.ts` (modify, the TokenLocker section ~L1316–1411) | Index both lockers. |
| `indexer/src/config/chains.ts` (modify) | `tokenLockerV2Address`. |
| `frontend/config/chains.ts` (modify) | `tokenLockerV2Address`. |
| `frontend/lib/tokenLockerApi.ts` (modify) | `locker` on rows, V2 pool lookup. |
| `frontend/app/[chain]/lock/page.tsx` (modify) | New locks to V2; per-lock routing; per-currency yield. |
| `frontend/components/lock/NFTLockPanel.tsx` (modify) | Position locks to V2 (V3 and V4). |

---

### Task 1: Core locker — fees, admin, plain locks, vesting

**Files:**
- Create: `v2/contracts/TokenLockerV2.sol`
- Create: `v2/contracts/test/MockWETH9.sol`, `MockV1StakingPool.sol`, `MockV1LockFactory.sol`, `MockLockerEscrow.sol`, `LockerCaller.sol`, `MockV3PositionManager.sol`, `MockV4PositionManager.sol` (all in `v2/contracts/test/`)
- Create: `v2/test/helpers/locker.ts`
- Test: `v2/test/tokenLockerV2.core.test.ts`

**Interfaces:**
- Produces (Solidity, used by every later task):
  - `constructor(address admin, address feeRecipient_, address v1Factory_, address v2Factory_, address v2StakingImpl_, address weth_, address v3PositionManager_, address v4PositionManager_)`
  - `lock(address token, uint256 amount, uint256 unlockTime, address v2StakingPool) payable returns (uint256 lockId)`
  - `lockVesting(address token, uint256 totalAmount, uint256 firstUnlockTime, uint256 interval, uint256 tranches, address v2StakingPool) payable returns (uint256 scheduleId)`
  - `unlock(uint256 lockId)`, `claimRewards(uint256 lockId)`
  - `locks(uint256) returns (address token, address owner, uint256 amount, uint256 unlockTime, bool withdrawn)`
  - `getLockCount()`, `getScheduleLockIds(uint256)`, `lockScheduleId(uint256)`, `nextScheduleId()`
  - `poolOf(address token) returns (uint8 kind, address pool, uint256 totalLocked, address[] currencies)` (kind: 0 None, 1 V1, 2 V2)
  - `pendingRewards(uint256 lockId) returns (address[] currencies, uint256[] net)`
  - Events `Locked(uint256 indexed lockId, address indexed token, address indexed owner, uint256 amount, uint256 unlockTime, address stakingPool)`, `Unlocked(uint256 indexed lockId, uint256 principal, address[] currencies, uint256[] rewards, uint256[] fees)`, `RewardsClaimed(uint256 indexed lockId, address[] currencies, uint256[] rewards, uint256[] fees)`, `VestingScheduleCreated(uint256 indexed scheduleId, address indexed token, address indexed owner, uint256 totalAmount, uint256 tranches, uint256 firstUnlockTime, uint256 interval)`, `PoolSet(address indexed token, uint8 kind, address pool)`, `HarvestSkipped(address indexed token, address pool)`, `PaidAsWeth(address indexed to, uint256 amount)`, `FeeRecipientUpdated(address indexed newRecipient)`
- Produces (TypeScript): `deployLocker()` fixture in `v2/test/helpers/locker.ts` returning `{ ethers, networkHelpers, locker, lockerAddress, token, weth, deployer, alice, bob, feeWallet, outsider, LOCK_FEE }` (extended in Tasks 2–3).

This task writes the WHOLE contract (pool and position code included) so later tasks only add tests and fix what they find; Task 1's tests cover the core paths, which run with every pool kind `None`.

- [ ] **Step 1: Write the test-only WETH**

`v2/contracts/test/MockWETH9.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test WETH: deposit wraps the call's value 1:1, withdraw unwraps.
contract MockWETH9 is ERC20 {
    constructor() ERC20("Wrapped Ether", "WETH") {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "withdraw");
    }

    /// @notice Test helper (the V1 pool mock funds rewards with it).
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
```

- [ ] **Step 2: Write the contract**

`v2/contracts/TokenLockerV2.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

/// @dev The V1 LaunchFactory's lookup of a launch token's staking pool (zero for a creator-fee launch).
interface IV1LaunchFactoryLike {
    function stakingPoolOf(address token) external view returns (address);
}

/// @dev What both pool kinds share: V1 StakingPool and V2 StakingPoolV2 stake, unstake and claim alike.
interface IStakePoolLike {
    function stakingToken() external view returns (IERC20);
    function stake(uint256 amount) external;
    function unstake(uint256 amount) external;
    function claim() external;
}

interface IV1StakingPoolLike {
    function weth() external view returns (IERC20);
    function pendingRewards(address account) external view returns (uint256 wethAmt, uint256 tokenAmt);
}

interface IV2StakingPoolLike {
    function rewardCurrency() external view returns (Currency);
    function factory() external view returns (address);
    function earned(address account) external view returns (uint256);
}

interface IWETH9Like {
    function deposit() external payable;
}

interface IPositionNftLike {
    function safeTransferFrom(address from, address to, uint256 tokenId) external;
    function transferFrom(address from, address to, uint256 tokenId) external;
}

interface IV3PositionManagerLike {
    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function collect(CollectParams calldata params) external payable returns (uint256 amount0, uint256 amount1);
}

interface IV4PositionManagerLike {
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
    /// @dev The second value is v4-periphery's PositionInfo (a uint256 user type).
    function getPoolAndPositionInfo(uint256 tokenId) external view returns (PoolKey memory, uint256);
}

/// @title TokenLockerV2
/// @notice Locks ERC-20s (plain or as a vesting schedule) and Uniswap V3/V4 LP positions. A locked
///         launch token is staked into its genuine staking pool while locked: a V1 StakingPool found
///         through the V1 factory, or a V2 StakingPoolV2 proven to be an exact clone of our
///         implementation staking that token. Yield is tracked per reward currency (V1: WETH and the
///         token; V2: the pair currency, native ETH included) and paid per lock, 10% of it (never the
///         principal) to the fee recipient. Not upgradeable; the owner can only change the fee recipient.
contract TokenLockerV2 is Ownable2Step, ReentrancyGuardTransient, IERC721Receiver {
    using SafeERC20 for IERC20;

    uint256 public constant LOCK_FEE = 0.001 ether;
    uint256 public constant FEE_BPS = 1000;
    uint256 private constant BPS = 10_000;
    uint256 private constant PRECISION = 1e36;
    uint256 public constant MAX_TRANCHES = 60;
    address private constant NATIVE = address(0);
    // v4-periphery Actions.sol
    uint8 private constant V4_DECREASE_LIQUIDITY = 0x01;
    uint8 private constant V4_TAKE_PAIR = 0x11;
    // Set (transiently) around every call into a staking pool: the only time plain ETH is accepted.
    bytes32 private constant IN_POOL_CALL_SLOT = keccak256("ignitionx.TokenLockerV2.inPoolCall");

    enum PoolKind {
        None,
        V1,
        V2
    }

    struct TokenPool {
        PoolKind kind;
        address pool;
        uint256 totalLocked;
        address[] currencies;
        uint256[] rewardPerUnit;
    }

    struct Lock {
        address token;
        address owner;
        uint256 amount;
        uint256 unlockTime;
        bool withdrawn;
    }

    struct PositionLock {
        address positionManager;
        uint256 tokenId;
        address owner;
        uint256 unlockTime;
        bool withdrawn;
    }

    address public immutable v1Factory;
    address public immutable v2Factory;
    address public immutable v2StakingImpl;
    address public immutable weth;
    address public immutable v3PositionManager;
    address public immutable v4PositionManager;
    /// @dev keccak256 of the EIP-1167 runtime code of a clone of `v2StakingImpl`.
    bytes32 private immutable _v2CloneCodehash;

    address public feeRecipient;

    mapping(address token => TokenPool) private _pools;
    Lock[] public locks; // index 0 unused
    mapping(uint256 lockId => mapping(uint256 currencyIndex => uint256)) private _paidPerUnit;

    uint256 public nextScheduleId = 1;
    mapping(uint256 lockId => uint256) public lockScheduleId;
    mapping(uint256 scheduleId => uint256[]) private _scheduleLockIds;

    PositionLock[] public positionLocks; // index 0 unused

    event Locked(uint256 indexed lockId, address indexed token, address indexed owner, uint256 amount, uint256 unlockTime, address stakingPool);
    event Unlocked(uint256 indexed lockId, uint256 principal, address[] currencies, uint256[] rewards, uint256[] fees);
    event RewardsClaimed(uint256 indexed lockId, address[] currencies, uint256[] rewards, uint256[] fees);
    event VestingScheduleCreated(
        uint256 indexed scheduleId, address indexed token, address indexed owner, uint256 totalAmount, uint256 tranches, uint256 firstUnlockTime, uint256 interval
    );
    event PoolSet(address indexed token, PoolKind kind, address pool);
    event HarvestSkipped(address indexed token, address pool);
    event PaidAsWeth(address indexed to, uint256 amount);
    event PositionLocked(uint256 indexed positionLockId, address indexed positionManager, uint256 indexed tokenId, address owner, uint256 unlockTime);
    event PositionUnlocked(uint256 indexed positionLockId);
    event PositionFeesCollected(uint256 indexed positionLockId, address indexed recipient);
    event FeeRecipientUpdated(address indexed newRecipient);

    error ZeroAmount();
    error ZeroAddress();
    error UnlockInPast();
    error NotLockOwner();
    error StillLocked();
    error AlreadyWithdrawn();
    error LockNotFound();
    error IncorrectLockFee();
    error FeeTransferFailed();
    error InvalidTrancheCount();
    error ZeroInterval();
    error AmountTooSmall();
    error NothingToClaim();
    error NotOurPool();
    error UnknownPositionManager();
    error UnexpectedEth();
    error CannotRenounce();

    constructor(
        address admin,
        address feeRecipient_,
        address v1Factory_,
        address v2Factory_,
        address v2StakingImpl_,
        address weth_,
        address v3PositionManager_,
        address v4PositionManager_
    ) Ownable(admin) {
        if (
            feeRecipient_ == address(0) || v1Factory_ == address(0) || v2Factory_ == address(0) || v2StakingImpl_ == address(0)
                || weth_ == address(0) || v3PositionManager_ == address(0) || v4PositionManager_ == address(0)
        ) revert ZeroAddress();
        feeRecipient = feeRecipient_;
        v1Factory = v1Factory_;
        v2Factory = v2Factory_;
        v2StakingImpl = v2StakingImpl_;
        weth = weth_;
        v3PositionManager = v3PositionManager_;
        v4PositionManager = v4PositionManager_;
        _v2CloneCodehash = keccak256(abi.encodePacked(hex"363d3d373d3d3d363d73", v2StakingImpl_, hex"5af43d82803e903d91602b57fd5bf3"));
        locks.push();
        positionLocks.push();
    }

    // ------------------------------------------------------------------
    // Owner
    // ------------------------------------------------------------------

    function setFeeRecipient(address newRecipient) external onlyOwner {
        if (newRecipient == address(0)) revert ZeroAddress();
        feeRecipient = newRecipient;
        emit FeeRecipientUpdated(newRecipient);
    }

    function renounceOwnership() public pure override {
        revert CannotRenounce();
    }

    /// @notice Plain ETH is accepted only from inside a call this contract makes to a staking pool
    ///         (a V2 pool paying a native-ETH reward).
    receive() external payable {
        if (!_inPoolCall()) revert UnexpectedEth();
    }

    // ------------------------------------------------------------------
    // ERC-20 locks
    // ------------------------------------------------------------------

    /// @notice Locks `amount` of `token` until `unlockTime`, paying exactly LOCK_FEE. A V1 launch token is
    ///         staked into its pool (found by this contract; `v2StakingPool` is ignored). For a V2 launch
    ///         token pass its StakingPoolV2; it is accepted only if it is genuine. Zero for a plain hold.
    function lock(address token, uint256 amount, uint256 unlockTime, address v2StakingPool)
        external
        payable
        nonReentrant
        returns (uint256 lockId)
    {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (unlockTime <= block.timestamp) revert UnlockInPast();
        _collectLockFee();

        TokenPool storage p = _pools[token];
        _wirePool(token, p, v2StakingPool);
        uint256 received = _pullAndStake(token, p, amount);
        lockId = _recordLock(token, received, unlockTime, p, 0);
    }

    /// @notice A vesting schedule: `tranches` equal parts (the last absorbs the rounding), the first
    ///         unlocking at `firstUnlockTime` and each next one `interval` seconds later. One LOCK_FEE.
    function lockVesting(
        address token,
        uint256 totalAmount,
        uint256 firstUnlockTime,
        uint256 interval,
        uint256 tranches,
        address v2StakingPool
    ) external payable nonReentrant returns (uint256 scheduleId) {
        if (token == address(0)) revert ZeroAddress();
        if (totalAmount == 0) revert ZeroAmount();
        if (tranches == 0 || tranches > MAX_TRANCHES) revert InvalidTrancheCount();
        if (tranches > 1 && interval == 0) revert ZeroInterval();
        if (firstUnlockTime <= block.timestamp) revert UnlockInPast();
        _collectLockFee();

        TokenPool storage p = _pools[token];
        _wirePool(token, p, v2StakingPool);
        uint256 received = _pullAndStake(token, p, totalAmount);
        if (received < tranches) revert AmountTooSmall();

        scheduleId = nextScheduleId++;
        uint256 perTranche = received / tranches;
        uint256 distributed;
        for (uint256 i = 0; i < tranches; i++) {
            uint256 amt = i == tranches - 1 ? received - distributed : perTranche;
            distributed += amt;
            uint256 lockId = _recordLock(token, amt, firstUnlockTime + i * interval, p, scheduleId);
            _scheduleLockIds[scheduleId].push(lockId);
        }
        emit VestingScheduleCreated(scheduleId, token, msg.sender, received, tranches, firstUnlockTime, interval);
    }

    /// @notice After unlockTime: the principal and this lock's yield (each currency, minus 10%) to its owner.
    function unlock(uint256 lockId) external nonReentrant {
        Lock storage l = _ownedLock(lockId);
        if (block.timestamp < l.unlockTime) revert StillLocked();

        TokenPool storage p = _pools[l.token];
        _harvest(l.token, p);
        uint256[] memory earned = _earned(lockId, l, p);
        _settlePaid(lockId, p);

        l.withdrawn = true;
        p.totalLocked -= l.amount;
        if (p.kind != PoolKind.None) {
            _enterPoolCall();
            IStakePoolLike(p.pool).unstake(l.amount);
            _exitPoolCall();
        }

        (uint256[] memory net, uint256[] memory fees) = _payRewards(p.currencies, earned, l.owner);
        IERC20(l.token).safeTransfer(l.owner, l.amount);
        emit Unlocked(lockId, l.amount, p.currencies, net, fees);
    }

    /// @notice This lock's yield so far, without unlocking (each currency, minus 10%).
    function claimRewards(uint256 lockId) external nonReentrant {
        Lock storage l = _ownedLock(lockId);
        TokenPool storage p = _pools[l.token];
        _harvest(l.token, p);
        uint256[] memory earned = _earned(lockId, l, p);
        bool any;
        for (uint256 i = 0; i < earned.length; i++) {
            if (earned[i] > 0) any = true;
        }
        if (!any) revert NothingToClaim();
        _settlePaid(lockId, p);
        (uint256[] memory net, uint256[] memory fees) = _payRewards(p.currencies, earned, l.owner);
        emit RewardsClaimed(lockId, p.currencies, net, fees);
    }

    // ------------------------------------------------------------------
    // LP positions (Uniswap V3 and V4)
    // ------------------------------------------------------------------

    /// @notice Locks a V3 or V4 position NFT until `unlockTime`, paying exactly LOCK_FEE. Approve this
    ///         contract for the NFT first.
    function lockPosition(address positionManager, uint256 tokenId, uint256 unlockTime)
        external
        payable
        nonReentrant
        returns (uint256 positionLockId)
    {
        if (positionManager != v3PositionManager && positionManager != v4PositionManager) revert UnknownPositionManager();
        if (unlockTime <= block.timestamp) revert UnlockInPast();
        _collectLockFee();
        IPositionNftLike(positionManager).safeTransferFrom(msg.sender, address(this), tokenId);
        positionLockId = positionLocks.length;
        positionLocks.push(PositionLock({positionManager: positionManager, tokenId: tokenId, owner: msg.sender, unlockTime: unlockTime, withdrawn: false}));
        emit PositionLocked(positionLockId, positionManager, tokenId, msg.sender, unlockTime);
    }

    /// @notice Sends a locked position's accrued trading fees to `recipient`; the position stays locked.
    function collectPositionFees(uint256 positionLockId, address recipient) external nonReentrant {
        PositionLock storage l = _ownedPositionLock(positionLockId);
        if (recipient == address(0)) revert ZeroAddress();
        if (l.positionManager == v3PositionManager) {
            IV3PositionManagerLike(l.positionManager).collect(
                IV3PositionManagerLike.CollectParams({tokenId: l.tokenId, recipient: recipient, amount0Max: type(uint128).max, amount1Max: type(uint128).max})
            );
        } else {
            (PoolKey memory key,) = IV4PositionManagerLike(l.positionManager).getPoolAndPositionInfo(l.tokenId);
            bytes memory actions = abi.encodePacked(V4_DECREASE_LIQUIDITY, V4_TAKE_PAIR);
            bytes[] memory params = new bytes[](2);
            params[0] = abi.encode(l.tokenId, uint256(0), uint128(0), uint128(0), bytes(""));
            params[1] = abi.encode(key.currency0, key.currency1, recipient);
            IV4PositionManagerLike(l.positionManager).modifyLiquidities(abi.encode(actions, params), block.timestamp);
        }
        emit PositionFeesCollected(positionLockId, recipient);
    }

    /// @notice After unlockTime the position goes back to its owner.
    function unlockPosition(uint256 positionLockId) external nonReentrant {
        PositionLock storage l = _ownedPositionLock(positionLockId);
        if (block.timestamp < l.unlockTime) revert StillLocked();
        l.withdrawn = true;
        IPositionNftLike(l.positionManager).transferFrom(address(this), l.owner, l.tokenId);
        emit PositionUnlocked(positionLockId);
    }

    /// @dev Only positions pulled in by lockPosition (this contract is the operator); anything sent
    ///      directly would have no lock record and be stuck, so it is refused.
    function onERC721Received(address operator, address, uint256, bytes calldata) external view returns (bytes4) {
        if (msg.sender != v3PositionManager && msg.sender != v4PositionManager) revert UnknownPositionManager();
        if (operator != address(this)) revert UnknownPositionManager();
        return IERC721Receiver.onERC721Received.selector;
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function getLockCount() external view returns (uint256) {
        return locks.length - 1;
    }

    function getPositionLockCount() external view returns (uint256) {
        return positionLocks.length - 1;
    }

    function getScheduleLockIds(uint256 scheduleId) external view returns (uint256[] memory) {
        return _scheduleLockIds[scheduleId];
    }

    function poolOf(address token) external view returns (PoolKind kind, address pool, uint256 totalLocked, address[] memory currencies) {
        TokenPool storage p = _pools[token];
        return (p.kind, p.pool, p.totalLocked, p.currencies);
    }

    /// @notice A lock's yield net of the 10% fee, per currency, including what its pool holds for this
    ///         contract but has not paid yet (shared pro rata), so the page shows what a claim would pay.
    function pendingRewards(uint256 lockId) external view returns (address[] memory currencies, uint256[] memory net) {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        Lock storage l = locks[lockId];
        TokenPool storage p = _pools[l.token];
        currencies = p.currencies;
        uint256 n = currencies.length;
        net = new uint256[](n);
        if (l.withdrawn || n == 0) return (currencies, net);
        uint256[] memory poolSide = new uint256[](n);
        if (p.totalLocked > 0) {
            if (p.kind == PoolKind.V1) {
                try IV1StakingPoolLike(p.pool).pendingRewards(address(this)) returns (uint256 w, uint256 t) {
                    poolSide[0] = w;
                    poolSide[1] = t;
                } catch {}
            } else if (p.kind == PoolKind.V2) {
                try IV2StakingPoolLike(p.pool).earned(address(this)) returns (uint256 e) {
                    poolSide[0] = e;
                } catch {}
            }
        }
        for (uint256 i = 0; i < n; i++) {
            uint256 rpu = p.rewardPerUnit[i] + (p.totalLocked > 0 ? (poolSide[i] * PRECISION) / p.totalLocked : 0);
            uint256 gross = ((rpu - _paidPerUnit[lockId][i]) * l.amount) / PRECISION;
            net[i] = gross - (gross * FEE_BPS) / BPS;
        }
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _collectLockFee() private {
        if (msg.value != LOCK_FEE) revert IncorrectLockFee();
        (bool sent,) = feeRecipient.call{value: msg.value}("");
        if (!sent) revert FeeTransferFailed();
    }

    /// @dev Fixes a token's pool the first time one is found. A V1 pool comes from the V1 factory and
    ///      must stake this token; a V2 pool must be a clone of our implementation, stake this token and
    ///      report our factory. Locks made while the token had no pool join it when it is wired.
    function _wirePool(address token, TokenPool storage p, address v2Pool) private {
        if (p.kind != PoolKind.None) return;
        address pool = _v1PoolOf(token);
        PoolKind kind = PoolKind.V1;
        if (pool == address(0)) {
            if (v2Pool == address(0)) return;
            if (!_isOurV2Pool(token, v2Pool)) revert NotOurPool();
            pool = v2Pool;
            kind = PoolKind.V2;
        }
        p.kind = kind;
        p.pool = pool;
        if (kind == PoolKind.V1) {
            p.currencies.push(address(IV1StakingPoolLike(pool).weth()));
            p.currencies.push(token);
            p.rewardPerUnit.push(0);
            p.rewardPerUnit.push(0);
        } else {
            p.currencies.push(Currency.unwrap(IV2StakingPoolLike(pool).rewardCurrency()));
            p.rewardPerUnit.push(0);
        }
        emit PoolSet(token, kind, pool);
        if (p.totalLocked > 0) _stake(p, token, p.totalLocked);
    }

    function _v1PoolOf(address token) private view returns (address) {
        try IV1LaunchFactoryLike(v1Factory).stakingPoolOf(token) returns (address pool) {
            if (pool == address(0) || pool.code.length == 0) return address(0);
            try IStakePoolLike(pool).stakingToken() returns (IERC20 t) {
                return address(t) == token ? pool : address(0);
            } catch {
                return address(0);
            }
        } catch {
            return address(0);
        }
    }

    function _isOurV2Pool(address token, address pool) private view returns (bool) {
        if (pool.codehash != _v2CloneCodehash) return false;
        try IStakePoolLike(pool).stakingToken() returns (IERC20 t) {
            if (address(t) != token) return false;
        } catch {
            return false;
        }
        try IV2StakingPoolLike(pool).factory() returns (address f) {
            return f == v2Factory;
        } catch {
            return false;
        }
    }

    function _pullAndStake(address token, TokenPool storage p, uint256 amount) private returns (uint256 received) {
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        received = IERC20(token).balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();
        _harvest(token, p);
        if (p.kind != PoolKind.None) _stake(p, token, received);
    }

    function _stake(TokenPool storage p, address token, uint256 amount) private {
        IERC20(token).forceApprove(p.pool, amount);
        _enterPoolCall();
        IStakePoolLike(p.pool).stake(amount);
        _exitPoolCall();
    }

    function _recordLock(address token, uint256 amount, uint256 unlockTime, TokenPool storage p, uint256 scheduleId)
        private
        returns (uint256 lockId)
    {
        lockId = locks.length;
        locks.push(Lock({token: token, owner: msg.sender, amount: amount, unlockTime: unlockTime, withdrawn: false}));
        _settlePaid(lockId, p);
        p.totalLocked += amount;
        if (scheduleId != 0) lockScheduleId[lockId] = scheduleId;
        emit Locked(lockId, token, msg.sender, amount, unlockTime, p.pool);
    }

    /// @dev Claims from the pool and credits what actually arrived, per currency, per locked unit. Any
    ///      failure (pool paused, a payout pending, nothing to claim) skips this round only.
    function _harvest(address token, TokenPool storage p) private {
        if (p.kind == PoolKind.None || p.totalLocked == 0) return;
        uint256 n = p.currencies.length;
        uint256[] memory before = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            before[i] = _balanceOf(p.currencies[i]);
        }
        bool ok;
        _enterPoolCall();
        try IStakePoolLike(p.pool).claim() {
            ok = true;
        } catch {}
        _exitPoolCall();
        if (!ok) {
            emit HarvestSkipped(token, p.pool);
            return;
        }
        for (uint256 i = 0; i < n; i++) {
            uint256 nowBal = _balanceOf(p.currencies[i]);
            if (nowBal > before[i]) p.rewardPerUnit[i] += ((nowBal - before[i]) * PRECISION) / p.totalLocked;
        }
    }

    function _earned(uint256 lockId, Lock storage l, TokenPool storage p) private view returns (uint256[] memory e) {
        uint256 n = p.currencies.length;
        e = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            e[i] = ((p.rewardPerUnit[i] - _paidPerUnit[lockId][i]) * l.amount) / PRECISION;
        }
    }

    function _settlePaid(uint256 lockId, TokenPool storage p) private {
        for (uint256 i = 0; i < p.rewardPerUnit.length; i++) {
            _paidPerUnit[lockId][i] = p.rewardPerUnit[i];
        }
    }

    function _payRewards(address[] storage currencies, uint256[] memory amounts, address to)
        private
        returns (uint256[] memory net, uint256[] memory fees)
    {
        uint256 n = amounts.length;
        net = new uint256[](n);
        fees = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            if (amounts[i] == 0) continue;
            fees[i] = (amounts[i] * FEE_BPS) / BPS;
            net[i] = amounts[i] - fees[i];
            if (fees[i] > 0) _send(currencies[i], feeRecipient, fees[i]);
            if (net[i] > 0) _send(currencies[i], to, net[i]);
        }
    }

    /// @dev Native ETH goes by call; a recipient that refuses it gets WETH instead, so a payout never
    ///      blocks an unlock or a claim.
    function _send(address currency, address to, uint256 amount) private {
        if (currency == NATIVE) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) {
                IWETH9Like(weth).deposit{value: amount}();
                IERC20(weth).safeTransfer(to, amount);
                emit PaidAsWeth(to, amount);
            }
        } else {
            IERC20(currency).safeTransfer(to, amount);
        }
    }

    function _balanceOf(address currency) private view returns (uint256) {
        return currency == NATIVE ? address(this).balance : IERC20(currency).balanceOf(address(this));
    }

    function _ownedLock(uint256 lockId) private view returns (Lock storage l) {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        l = locks[lockId];
        if (l.owner != msg.sender) revert NotLockOwner();
        if (l.withdrawn) revert AlreadyWithdrawn();
    }

    function _ownedPositionLock(uint256 positionLockId) private view returns (PositionLock storage l) {
        if (positionLockId == 0 || positionLockId >= positionLocks.length) revert LockNotFound();
        l = positionLocks[positionLockId];
        if (l.owner != msg.sender) revert NotLockOwner();
        if (l.withdrawn) revert AlreadyWithdrawn();
    }

    function _enterPoolCall() private {
        bytes32 slot = IN_POOL_CALL_SLOT;
        assembly ("memory-safe") {
            tstore(slot, 1)
        }
    }

    function _exitPoolCall() private {
        bytes32 slot = IN_POOL_CALL_SLOT;
        assembly ("memory-safe") {
            tstore(slot, 0)
        }
    }

    function _inPoolCall() private view returns (bool v) {
        bytes32 slot = IN_POOL_CALL_SLOT;
        assembly ("memory-safe") {
            v := tload(slot)
        }
    }
}
```

- [ ] **Step 3: Compile**

Run: `cd v2 && npx hardhat build`
Expected: compiles with no errors. If `ReentrancyGuardTransient` is reported missing, check `node_modules/@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol` exists (OZ 5.1+); do not switch to the storage guard without telling the controller.

- [ ] **Step 4: Write the shared fixture**

`v2/test/helpers/locker.ts`:

```ts
import { network } from "hardhat";

export const LOCK_FEE = 10n ** 15n; // 0.001 ether
export const E18 = 10n ** 18n;
export const DAY = 86_400;

// Created once per test file that imports it; loadFixture snapshots per test.
export const conn = await network.create({ override: { allowBlocksWithSameTimestamp: true } });
export const { ethers, networkHelpers } = conn;

/// The locker with every external dependency it has: a V1 factory and pool, a real StakingPoolV2
/// implementation cloned by TestCloner (which plays the V2 factory) with a mock escrow, WETH, and mock
/// V3/V4 position managers. Pools and positions are created by the tests that need them.
export async function deployLocker() {
  const [deployer, alice, bob, feeWallet, outsider] = await ethers.getSigners();
  const token = await ethers.deployContract("MockERC20", ["Launch", "LT"]);
  const weth = await ethers.deployContract("MockWETH9");
  const usdg = await ethers.deployContract("MockERC20Decimals", ["Global Dollar", "USDG", 6]);
  const v1Factory = await ethers.deployContract("MockV1LockFactory");
  const escrow = await ethers.deployContract("MockLockerEscrow", [feeWallet.address]);
  const cloner = await ethers.deployContract("TestCloner");
  const stakingImpl = await ethers.deployContract("StakingPoolV2", [await cloner.getAddress(), await escrow.getAddress()]);
  const v3pm = await ethers.deployContract("MockV3PositionManager");
  const v4pm = await ethers.deployContract("MockV4PositionManager");
  const locker = await ethers.deployContract("TokenLockerV2", [
    deployer.address,
    feeWallet.address,
    await v1Factory.getAddress(),
    await cloner.getAddress(),
    await stakingImpl.getAddress(),
    await weth.getAddress(),
    await v3pm.getAddress(),
    await v4pm.getAddress(),
  ]);
  const lockerAddress = await locker.getAddress();
  for (const s of [alice, bob, outsider]) {
    await token.mint(s.address, 1_000_000n * E18);
    await token.connect(s).approve(lockerAddress, ethers.MaxUint256);
  }
  return { locker, lockerAddress, token, weth, usdg, v1Factory, escrow, cloner, stakingImpl, v3pm, v4pm, deployer, alice, bob, feeWallet, outsider };
}

export type LockerCtx = Awaited<ReturnType<typeof deployLocker>>;

export async function now(): Promise<number> {
  return networkHelpers.time.latest();
}
```

The fixture deploys the test mocks written in the next step.

- [ ] **Step 4b: Write the test mocks (pools, escrow, caller, position managers)**


`v2/contracts/test/MockV1LockFactory.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The V1 LaunchFactory's `stakingPoolOf`, set by the test.
contract MockV1LockFactory {
    mapping(address => address) public stakingPoolOf;

    function setPool(address token, address pool) external {
        stakingPoolOf[token] = pool;
    }
}
```

`v2/contracts/test/MockV1StakingPool.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice The V1 StakingPool's shape: stake/unstake settle into pending, claim pays WETH and the staking
///         token and reverts NothingToClaim when there is nothing. `notifyReward` (test only) spreads
///         rewards over the stake; `setBroken` makes claim revert.
contract MockV1StakingPool {
    using SafeERC20 for IERC20;

    IERC20 public immutable stakingToken;
    IERC20 public immutable weth;
    uint256 public totalStaked;
    uint256 private _wethPerShare;
    uint256 private _tokenPerShare;
    bool public broken;
    mapping(address => uint256) public staked;
    mapping(address => uint256) private _wethPaid;
    mapping(address => uint256) private _tokenPaid;
    mapping(address => uint256) private _pendingWeth;
    mapping(address => uint256) private _pendingToken;

    error NothingToClaim();
    error Broken();

    constructor(IERC20 stakingToken_, IERC20 weth_) {
        stakingToken = stakingToken_;
        weth = weth_;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function notifyReward(uint256 wethAmt, uint256 tokenAmt) external {
        if (wethAmt > 0) weth.safeTransferFrom(msg.sender, address(this), wethAmt);
        if (tokenAmt > 0) stakingToken.safeTransferFrom(msg.sender, address(this), tokenAmt);
        _wethPerShare += (wethAmt * 1e36) / totalStaked;
        _tokenPerShare += (tokenAmt * 1e36) / totalStaked;
    }

    function pendingRewards(address a) public view returns (uint256 w, uint256 t) {
        w = _pendingWeth[a] + (staked[a] * (_wethPerShare - _wethPaid[a])) / 1e36;
        t = _pendingToken[a] + (staked[a] * (_tokenPerShare - _tokenPaid[a])) / 1e36;
    }

    function stake(uint256 amount) external {
        _settle(msg.sender);
        stakingToken.safeTransferFrom(msg.sender, address(this), amount);
        staked[msg.sender] += amount;
        totalStaked += amount;
    }

    function unstake(uint256 amount) external {
        _settle(msg.sender);
        staked[msg.sender] -= amount;
        totalStaked -= amount;
        stakingToken.safeTransfer(msg.sender, amount);
    }

    function claim() external {
        if (broken) revert Broken();
        _settle(msg.sender);
        uint256 w = _pendingWeth[msg.sender];
        uint256 t = _pendingToken[msg.sender];
        if (w == 0 && t == 0) revert NothingToClaim();
        _pendingWeth[msg.sender] = 0;
        _pendingToken[msg.sender] = 0;
        if (w > 0) weth.safeTransfer(msg.sender, w);
        if (t > 0) stakingToken.safeTransfer(msg.sender, t);
    }

    function _settle(address a) private {
        (uint256 w, uint256 t) = pendingRewards(a);
        _pendingWeth[a] = w;
        _pendingToken[a] = t;
        _wethPaid[a] = _wethPerShare;
        _tokenPaid[a] = _tokenPerShare;
    }
}
```

`v2/contracts/test/MockLockerEscrow.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Dest} from "../interfaces/IIgnitionXHook.sol";

interface IRewardReceiverLike {
    function notifyReward(uint256 amount) external payable;
}

/// @notice The escrow a real StakingPoolV2 clone talks to: `distributeStakers` (revertable on demand),
///         `pending` (settable, to make `stake` refuse with StakersPayoutPending) and `feeWallet`. `pay`
///         funds a pool the way the real escrow does (native as value, ERC-20 transferred first).
contract MockLockerEscrow {
    address public immutable feeWallet;
    bool public distributeReverts;
    uint256 public pendingStakers;

    constructor(address feeWallet_) {
        feeWallet = feeWallet_;
    }

    function setDistributeReverts(bool v) external {
        distributeReverts = v;
    }

    function setPendingStakers(uint256 v) external {
        pendingStakers = v;
    }

    function distributeStakers(PoolId) external view {
        require(!distributeReverts, "distribute");
    }

    function pending(PoolId, Dest d) external view returns (uint256) {
        return d == Dest.Stakers ? pendingStakers : 0;
    }

    function pay(address pool, address currency, uint256 amount) external payable {
        if (currency == address(0)) {
            IRewardReceiverLike(pool).notifyReward{value: amount}(amount);
        } else {
            IERC20(currency).transferFrom(msg.sender, pool, amount);
            IRewardReceiverLike(pool).notifyReward(amount);
        }
    }
}
```

Check `v2/contracts/interfaces/IIgnitionXHook.sol` declares `enum Dest { Stakers, Creator, Burn }`; if `Dest` lives in another file, import it from there.

`v2/contracts/test/LockerCaller.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice A contract lock owner. `refuseEth` makes it reject plain ETH (to test the WETH fallback).
contract LockerCaller {
    bool public refuseEth;

    function setRefuseEth(bool v) external {
        refuseEth = v;
    }

    function approve(IERC20 token, address spender, uint256 amount) external {
        token.approve(spender, amount);
    }

    function exec(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call{value: msg.value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return ret;
    }

    receive() external payable {
        require(!refuseEth, "no eth");
    }
}
```


`v2/contracts/test/MockV3PositionManager.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice V3 NonfungiblePositionManager shape: positions are NFTs; `collect` pays the owed fees of
///         two ERC-20s (set by the test) to the recipient, for the owner or an approved caller only.
contract MockV3PositionManager is ERC721 {
    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    struct Owed {
        IERC20 token0;
        IERC20 token1;
        uint256 amount0;
        uint256 amount1;
    }

    uint256 public nextId = 1;
    mapping(uint256 => Owed) public owed;

    constructor() ERC721("V3 Positions", "UNI-V3-POS") {}

    function mint(address to) external returns (uint256 id) {
        id = nextId++;
        _mint(to, id);
    }

    function setOwed(uint256 id, IERC20 t0, IERC20 t1, uint256 a0, uint256 a1) external {
        owed[id] = Owed(t0, t1, a0, a1);
    }

    function collect(CollectParams calldata p) external payable returns (uint256 a0, uint256 a1) {
        require(_isAuthorized(ownerOf(p.tokenId), msg.sender, p.tokenId), "not approved");
        Owed memory o = owed[p.tokenId];
        delete owed[p.tokenId];
        if (o.amount0 > 0) o.token0.transfer(p.recipient, o.amount0);
        if (o.amount1 > 0) o.token1.transfer(p.recipient, o.amount1);
        return (o.amount0, o.amount1);
    }
}
```

`v2/contracts/test/MockV4PositionManager.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

/// @notice V4 PositionManager shape for fee collection: `modifyLiquidities` accepts exactly
///         DECREASE_LIQUIDITY(tokenId, 0, ...) then TAKE_PAIR(currency0, currency1, recipient) from the
///         position's owner, and pays the owed amounts (native ETH included) to the recipient.
contract MockV4PositionManager is ERC721 {
    uint256 public nextId = 1;
    mapping(uint256 => PoolKey) private _keys;
    mapping(uint256 => uint256[2]) public owed;
    address public lastRecipient;

    constructor() ERC721("V4 Positions", "UNI-V4-POSM") {}

    receive() external payable {}

    function mint(address to, PoolKey calldata key) external returns (uint256 id) {
        id = nextId++;
        _keys[id] = key;
        _mint(to, id);
    }

    function setOwed(uint256 id, uint256 a0, uint256 a1) external {
        owed[id] = [a0, a1];
    }

    function getPoolAndPositionInfo(uint256 id) external view returns (PoolKey memory, uint256) {
        return (_keys[id], 0);
    }

    function modifyLiquidities(bytes calldata unlockData, uint256) external payable {
        (bytes memory actions, bytes[] memory params) = abi.decode(unlockData, (bytes, bytes[]));
        require(actions.length == 2 && uint8(actions[0]) == 0x01 && uint8(actions[1]) == 0x11, "actions");
        (uint256 id, uint256 liquidity,,,) = abi.decode(params[0], (uint256, uint256, uint128, uint128, bytes));
        require(liquidity == 0, "liquidity");
        require(_isAuthorized(ownerOf(id), msg.sender, id), "not approved");
        (Currency c0, Currency c1, address recipient) = abi.decode(params[1], (Currency, Currency, address));
        PoolKey memory k = _keys[id];
        require(Currency.unwrap(c0) == Currency.unwrap(k.currency0) && Currency.unwrap(c1) == Currency.unwrap(k.currency1), "pair");
        uint256[2] memory o = owed[id];
        delete owed[id];
        lastRecipient = recipient;
        _pay(c0, recipient, o[0]);
        _pay(c1, recipient, o[1]);
    }

    function _pay(Currency c, address to, uint256 amount) private {
        if (amount == 0) return;
        if (Currency.unwrap(c) == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            require(ok, "eth");
        } else {
            IERC20(Currency.unwrap(c)).transfer(to, amount);
        }
    }
}
```


- [ ] **Step 5: Write the failing core tests**

`v2/test/tokenLockerV2.core.test.ts`:

```ts
import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const ZERO = ethers.ZeroAddress;

describe("TokenLockerV2 — core", () => {
  describe("admin", () => {
    it("stores the wiring and refuses zero addresses", async () => {
      const ctx = await loadFixture(deployLocker);
      expect(await ctx.locker.feeRecipient()).to.equal(ctx.feeWallet.address);
      expect(await ctx.locker.weth()).to.equal(await ctx.weth.getAddress());
      expect(await ctx.locker.LOCK_FEE()).to.equal(LOCK_FEE);
      expect(await ctx.locker.FEE_BPS()).to.equal(1000n);
      const args = [ctx.deployer.address, ctx.feeWallet.address, ZERO, ZERO, ZERO, ZERO, ZERO, ZERO];
      await expect(ethers.deployContract("TokenLockerV2", args)).to.be.revertedWithCustomError(ctx.locker, "ZeroAddress");
    });

    it("only the owner sets the fee recipient, and ownership cannot be renounced", async () => {
      const ctx = await loadFixture(deployLocker);
      await expect(ctx.locker.connect(ctx.alice).setFeeRecipient(ctx.alice.address)).to.be.revertedWithCustomError(ctx.locker, "OwnableUnauthorizedAccount");
      await expect(ctx.locker.setFeeRecipient(ctx.bob.address)).to.emit(ctx.locker, "FeeRecipientUpdated").withArgs(ctx.bob.address);
      await expect(ctx.locker.renounceOwnership()).to.be.revertedWithCustomError(ctx.locker, "CannotRenounce");
    });

    it("hands ownership over in two steps", async () => {
      const ctx = await loadFixture(deployLocker);
      await ctx.locker.transferOwnership(ctx.bob.address);
      expect(await ctx.locker.owner()).to.equal(ctx.deployer.address);
      expect(await ctx.locker.pendingOwner()).to.equal(ctx.bob.address);
      await ctx.locker.connect(ctx.bob).acceptOwnership();
      expect(await ctx.locker.owner()).to.equal(ctx.bob.address);
    });

    it("refuses plain ETH", async () => {
      const ctx = await loadFixture(deployLocker);
      await expect(ctx.alice.sendTransaction({ to: ctx.lockerAddress, value: 1n })).to.be.revertedWithCustomError(ctx.locker, "UnexpectedEth");
    });
  });

  describe("plain locks", () => {
    it("charges exactly the fee, holds the tokens and records the lock", async () => {
      const ctx = await loadFixture(deployLocker);
      const unlockAt = (await now()) + 30 * DAY;
      await expect(ctx.locker.connect(ctx.alice).lock(await ctx.token.getAddress(), 100n * E18, unlockAt, ZERO, { value: LOCK_FEE - 1n }))
        .to.be.revertedWithCustomError(ctx.locker, "IncorrectLockFee");
      await expect(() => ctx.locker.connect(ctx.alice).lock(ctx.token, 100n * E18, unlockAt, ZERO, { value: LOCK_FEE }))
        .to.changeEtherBalance(ctx.feeWallet, LOCK_FEE);
      expect(await ctx.token.balanceOf(ctx.lockerAddress)).to.equal(100n * E18);
      const l = await ctx.locker.locks(1);
      expect(l.owner).to.equal(ctx.alice.address);
      expect(l.amount).to.equal(100n * E18);
      expect(l.unlockTime).to.equal(BigInt(unlockAt));
      const [kind, pool, total, currencies] = await ctx.locker.poolOf(ctx.token);
      expect(kind).to.equal(0n);
      expect(pool).to.equal(ZERO);
      expect(total).to.equal(100n * E18);
      expect([...currencies]).to.deep.equal([]);
    });

    it("refuses bad input", async () => {
      const ctx = await loadFixture(deployLocker);
      const t = (await now()) + DAY;
      await expect(ctx.locker.connect(ctx.alice).lock(ZERO, 1n, t, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "ZeroAddress");
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, 0n, t, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "ZeroAmount");
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, 1n, (await now()) - 1, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "UnlockInPast");
    });

    it("unlocks only for the owner, only after the date, only once", async () => {
      const ctx = await loadFixture(deployLocker);
      const unlockAt = (await now()) + 10 * DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 50n * E18, unlockAt, ZERO, { value: LOCK_FEE });
      await expect(ctx.locker.connect(ctx.alice).unlock(1)).to.be.revertedWithCustomError(ctx.locker, "StillLocked");
      await time.increaseTo(unlockAt);
      await expect(ctx.locker.connect(ctx.bob).unlock(1)).to.be.revertedWithCustomError(ctx.locker, "NotLockOwner");
      await expect(() => ctx.locker.connect(ctx.alice).unlock(1)).to.changeTokenBalance(ctx.token, ctx.alice, 50n * E18);
      await expect(ctx.locker.connect(ctx.alice).unlock(1)).to.be.revertedWithCustomError(ctx.locker, "AlreadyWithdrawn");
      await expect(ctx.locker.connect(ctx.alice).unlock(99)).to.be.revertedWithCustomError(ctx.locker, "LockNotFound");
      const [, , total] = await ctx.locker.poolOf(ctx.token);
      expect(total).to.equal(0n);
    });

    it("a plain lock has nothing to claim", async () => {
      const ctx = await loadFixture(deployLocker);
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, (await now()) + DAY, ZERO, { value: LOCK_FEE });
      await expect(ctx.locker.connect(ctx.alice).claimRewards(1)).to.be.revertedWithCustomError(ctx.locker, "NothingToClaim");
      const [currencies, net] = await ctx.locker.pendingRewards(1);
      expect([...currencies]).to.deep.equal([]);
      expect([...net]).to.deep.equal([]);
    });
  });

  describe("vesting", () => {
    it("splits into tranches, the last absorbing the remainder, for one fee", async () => {
      const ctx = await loadFixture(deployLocker);
      const first = (await now()) + 30 * DAY;
      await expect(() =>
        ctx.locker.connect(ctx.alice).lockVesting(ctx.token, 100n * E18 + 1n, first, 30 * DAY, 3, ZERO, { value: LOCK_FEE }),
      ).to.changeEtherBalance(ctx.feeWallet, LOCK_FEE);
      const ids = await ctx.locker.getScheduleLockIds(1);
      expect(ids.map(Number)).to.deep.equal([1, 2, 3]);
      const amounts = await Promise.all(ids.map(async (id: bigint) => (await ctx.locker.locks(id)).amount));
      const per = (100n * E18 + 1n) / 3n;
      expect(amounts).to.deep.equal([per, per, 100n * E18 + 1n - 2n * per]);
      expect((await ctx.locker.locks(3)).unlockTime).to.equal(BigInt(first + 60 * DAY));
      expect(await ctx.locker.lockScheduleId(2)).to.equal(1n);
      expect(await ctx.locker.nextScheduleId()).to.equal(2n);
    });

    it("refuses bad schedules", async () => {
      const ctx = await loadFixture(deployLocker);
      const first = (await now()) + DAY;
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, E18, first, DAY, 0, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "InvalidTrancheCount");
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, E18, first, DAY, 61, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "InvalidTrancheCount");
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, E18, first, 0, 2, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "ZeroInterval");
      await expect(ctx.locker.connect(ctx.alice).lockVesting(ctx.token, 2n, first, DAY, 3, ZERO, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "AmountTooSmall");
    });

    it("each tranche unlocks on its own date", async () => {
      const ctx = await loadFixture(deployLocker);
      const first = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lockVesting(ctx.token, 90n * E18, first, DAY, 3, ZERO, { value: LOCK_FEE });
      await time.increaseTo(first);
      await ctx.locker.connect(ctx.alice).unlock(1);
      await expect(ctx.locker.connect(ctx.alice).unlock(2)).to.be.revertedWithCustomError(ctx.locker, "StillLocked");
      await time.increaseTo(first + DAY);
      await expect(() => ctx.locker.connect(ctx.alice).unlock(2)).to.changeTokenBalance(ctx.token, ctx.alice, 30n * E18);
    });
  });
});
```

- [ ] **Step 6: Run the core tests**

Run: `cd v2 && npx hardhat test test/tokenLockerV2.core.test.ts`
Expected: all pass. A failure here is a contract bug: fix `TokenLockerV2.sol`, not the test, unless the test contradicts the spec.

- [ ] **Step 7: Check the contract size**

Run: `cd v2 && npx hardhat size-contracts 2>&1 | grep -i TokenLockerV2`
Expected: under 24 KiB (24,576 bytes).

- [ ] **Step 8: Commit**

```bash
git add v2/contracts/TokenLockerV2.sol v2/contracts/test/MockWETH9.sol v2/contracts/test/MockV1LockFactory.sol v2/contracts/test/MockV1StakingPool.sol v2/contracts/test/MockLockerEscrow.sol v2/contracts/test/LockerCaller.sol v2/contracts/test/MockV3PositionManager.sol v2/contracts/test/MockV4PositionManager.sol v2/test/helpers/locker.ts v2/test/tokenLockerV2.core.test.ts
git commit -m "TokenLockerV2: the contract and its core tests (fees, admin, plain locks, vesting)" -- v2/contracts/TokenLockerV2.sol v2/contracts/test/MockWETH9.sol v2/contracts/test/MockV1LockFactory.sol v2/contracts/test/MockV1StakingPool.sol v2/contracts/test/MockLockerEscrow.sol v2/contracts/test/LockerCaller.sol v2/contracts/test/MockV3PositionManager.sol v2/contracts/test/MockV4PositionManager.sol v2/test/helpers/locker.ts v2/test/tokenLockerV2.core.test.ts
```

---

### Task 2: Pools and yield — selection, staking, harvest, payouts

**Files:**
- Test: `v2/test/tokenLockerV2.pools.test.ts`
- Modify (only if a test exposes a bug): `v2/contracts/TokenLockerV2.sol`

**Interfaces:**
- Consumes: Task 1's contract and `deployLocker` fixture.
- Produces: nothing new for later tasks (tests, and contract fixes if a test exposes a bug).

- [ ] **Step 1: The mocks**

The pool, factory, escrow and caller mocks were written in Task 1 Step 4b (`MockV1StakingPool`, `MockV1LockFactory`, `MockLockerEscrow`, `LockerCaller`).

- [ ] **Step 2: Write the failing pool tests**

`v2/test/tokenLockerV2.pools.test.ts`:

```ts
import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now, type LockerCtx } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const ZERO = ethers.ZeroAddress;
const POOL_ID = "0x" + "11".repeat(32);

async function v1Pool(ctx: LockerCtx) {
  const pool = await ethers.deployContract("MockV1StakingPool", [await ctx.token.getAddress(), await ctx.weth.getAddress()]);
  await ctx.v1Factory.setPool(ctx.token, pool);
  return pool;
}

/// A real StakingPoolV2 clone for `ctx.token`, made by TestCloner (the V2 "factory" the locker trusts).
async function v2Pool(ctx: LockerCtx, rewardCurrency: string, stakingToken?: string) {
  const data = ctx.stakingImpl.interface.encodeFunctionData("initialize", [stakingToken ?? (await ctx.token.getAddress()), rewardCurrency, POOL_ID]);
  const tx = await ctx.cloner.clone(ctx.stakingImpl, data);
  const ev = (await tx.wait()).logs.map((l: any) => ctx.cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned");
  return ethers.getContractAt("StakingPoolV2", ev.args.clone);
}

async function fundV1(ctx: LockerCtx, pool: any, wethAmt: bigint, tokenAmt: bigint) {
  await ctx.weth.mint(ctx.deployer.address, wethAmt);
  await ctx.token.mint(ctx.deployer.address, tokenAmt);
  await ctx.weth.approve(pool, wethAmt);
  await ctx.token.approve(pool, tokenAmt);
  await pool.notifyReward(wethAmt, tokenAmt);
}

describe("TokenLockerV2 — pools and yield", () => {
  describe("pool selection", () => {
    it("finds a V1 pool itself and ignores the caller's pool argument", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, 10n * E18, (await now()) + DAY, ctx.outsider.address, { value: LOCK_FEE }))
        .to.emit(ctx.locker, "PoolSet").withArgs(await ctx.token.getAddress(), 1, await pool.getAddress());
      const [kind, p, total, currencies] = await ctx.locker.poolOf(ctx.token);
      expect([kind, p, total]).to.deep.equal([1n, await pool.getAddress(), 10n * E18]);
      expect([...currencies]).to.deep.equal([await ctx.weth.getAddress(), await ctx.token.getAddress()]);
      expect(await pool.staked(ctx.lockerAddress)).to.equal(10n * E18);
    });

    it("a V1 factory answer whose pool stakes another token is a plain hold", async () => {
      const ctx = await loadFixture(deployLocker);
      const other = await ethers.deployContract("MockERC20", ["Other", "OT"]);
      const wrong = await ethers.deployContract("MockV1StakingPool", [await other.getAddress(), await ctx.weth.getAddress()]);
      await ctx.v1Factory.setPool(ctx.token, wrong);
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, (await now()) + DAY, ZERO, { value: LOCK_FEE });
      const [kind] = await ctx.locker.poolOf(ctx.token);
      expect(kind).to.equal(0n);
    });

    it("accepts a genuine V2 clone and reads its reward currency", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 5n * E18, (await now()) + DAY, pool, { value: LOCK_FEE });
      const [kind, p, , currencies] = await ctx.locker.poolOf(ctx.token);
      expect([kind, p]).to.deep.equal([2n, await pool.getAddress()]);
      expect([...currencies]).to.deep.equal([ZERO]);
      expect(await pool.balanceOf(ctx.lockerAddress)).to.equal(5n * E18);
    });

    it("refuses a fake pool, a clone staking another token, and a clone of another implementation", async () => {
      const ctx = await loadFixture(deployLocker);
      const t = (await now()) + DAY;
      const fake = await ethers.deployContract("MockV1StakingPool", [await ctx.token.getAddress(), await ctx.weth.getAddress()]);
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, fake, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "NotOurPool");
      const other = await ethers.deployContract("MockERC20", ["Other", "OT"]);
      const foreign = await v2Pool(ctx, ZERO, await other.getAddress());
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, foreign, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "NotOurPool");
      const otherImpl = await ethers.deployContract("StakingPoolV2", [await ctx.cloner.getAddress(), await ctx.escrow.getAddress()]);
      const data = otherImpl.interface.encodeFunctionData("initialize", [await ctx.token.getAddress(), ZERO, POOL_ID]);
      const rec = await (await ctx.cloner.clone(otherImpl, data)).wait();
      const lookalike = rec.logs.map((l: any) => ctx.cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned").args.clone;
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, lookalike, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "NotOurPool");
    });

    it("locks made before a pool was known join it when it is wired, and the pool is then fixed", async () => {
      const ctx = await loadFixture(deployLocker);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 3n * E18, t, ZERO, { value: LOCK_FEE });
      const pool = await v2Pool(ctx, ZERO);
      await ctx.locker.connect(ctx.bob).lock(ctx.token, 2n * E18, t, pool, { value: LOCK_FEE });
      expect(await pool.balanceOf(ctx.lockerAddress)).to.equal(5n * E18);
      const second = await v2Pool(ctx, ZERO);
      await ctx.locker.connect(ctx.bob).lock(ctx.token, E18, t, second, { value: LOCK_FEE });
      expect(await second.balanceOf(ctx.lockerAddress)).to.equal(0n);
      expect(await pool.balanceOf(ctx.lockerAddress)).to.equal(6n * E18);
    });
  });

  describe("V1 yield (WETH and the token)", () => {
    it("shares yield by amount and time, charges 10%, and pays the rest", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      const t = (await now()) + 10 * DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 30n * E18, t, ZERO, { value: LOCK_FEE });
      await ctx.locker.connect(ctx.bob).lock(ctx.token, 10n * E18, t, ZERO, { value: LOCK_FEE });
      await fundV1(ctx, pool, 4n * E18, 8n * E18);
      const [, net] = await ctx.locker.pendingRewards(1);
      expect([...net]).to.deep.equal([(3n * E18 * 9n) / 10n, (6n * E18 * 9n) / 10n]);
      await expect(ctx.locker.connect(ctx.alice).claimRewards(1)).to.emit(ctx.locker, "RewardsClaimed");
      expect(await ctx.weth.balanceOf(ctx.alice.address)).to.equal((3n * E18 * 9n) / 10n);
      expect(await ctx.weth.balanceOf(ctx.feeWallet.address)).to.equal((3n * E18) / 10n);
      await expect(ctx.locker.connect(ctx.alice).claimRewards(1)).to.be.revertedWithCustomError(ctx.locker, "NothingToClaim");
      await time.increaseTo(t);
      const before = await ctx.token.balanceOf(ctx.bob.address);
      await ctx.locker.connect(ctx.bob).unlock(2);
      expect((await ctx.token.balanceOf(ctx.bob.address)) - before).to.equal(10n * E18 + (2n * E18 * 9n) / 10n);
      expect(await ctx.weth.balanceOf(ctx.bob.address)).to.equal((E18 * 9n) / 10n);
    });

    it("a lock made after a reward gets none of it", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, ZERO, { value: LOCK_FEE });
      await fundV1(ctx, pool, E18, 0n);
      await ctx.locker.connect(ctx.bob).lock(ctx.token, E18, t, ZERO, { value: LOCK_FEE });
      const [, netBob] = await ctx.locker.pendingRewards(2);
      expect([...netBob]).to.deep.equal([0n, 0n]);
      const [, netAlice] = await ctx.locker.pendingRewards(1);
      expect(netAlice[0]).to.equal((E18 * 9n) / 10n);
    });

    it("a pool whose claim reverts never blocks an unlock", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v1Pool(ctx);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 7n * E18, t, ZERO, { value: LOCK_FEE });
      await fundV1(ctx, pool, E18, 0n);
      await pool.setBroken(true);
      await time.increaseTo(t);
      await expect(ctx.locker.connect(ctx.alice).unlock(1)).to.emit(ctx.locker, "HarvestSkipped");
      expect(await ctx.token.balanceOf(ctx.alice.address)).to.equal(1_000_000n * E18);
    });
  });

  describe("V2 yield (pair currency)", () => {
    it("native ETH rewards are measured, shared and paid as ETH", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, 3n * E18, t, pool, { value: LOCK_FEE });
      await ctx.locker.connect(ctx.bob).lock(ctx.token, E18, t, pool, { value: LOCK_FEE });
      await ctx.escrow.pay(pool, ZERO, 4n * E18, { value: 4n * E18 });
      const [currencies, net] = await ctx.locker.pendingRewards(1);
      expect([...currencies]).to.deep.equal([ZERO]);
      expect([...net]).to.deep.equal([(3n * E18 * 9n) / 10n]);
      await expect(() => ctx.locker.connect(ctx.alice).claimRewards(1)).to.changeEtherBalances(
        // The harvest brings 4 ETH in (both locks' share); the claim sends 0.3 + 2.7 out: the locker nets +1.
        [ctx.feeWallet, ctx.lockerAddress],
        [(3n * E18) / 10n, E18],
      );
    });

    it("ERC-20 rewards (USDG) are paid in USDG", async () => {
      const ctx = await loadFixture(deployLocker);
      const usdg = await ctx.usdg.getAddress();
      const pool = await v2Pool(ctx, usdg);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, pool, { value: LOCK_FEE });
      await ctx.usdg.mint(ctx.deployer.address, 1_000_000n);
      await ctx.usdg.approve(ctx.escrow, 1_000_000n);
      await ctx.escrow.pay(pool, usdg, 1_000_000n);
      await time.increaseTo(t);
      await ctx.locker.connect(ctx.alice).unlock(1);
      expect(await ctx.usdg.balanceOf(ctx.alice.address)).to.equal(900_000n);
      expect(await ctx.usdg.balanceOf(ctx.feeWallet.address)).to.equal(100_000n);
    });

    it("an owner that refuses ETH is paid in WETH", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      const owner = await ethers.deployContract("LockerCaller");
      await ctx.token.mint(owner, 10n * E18);
      await owner.approve(ctx.token, ctx.lockerAddress, ethers.MaxUint256);
      const t = (await now()) + DAY;
      const data = ctx.locker.interface.encodeFunctionData("lock", [await ctx.token.getAddress(), 2n * E18, t, await pool.getAddress()]);
      await owner.exec(ctx.lockerAddress, data, { value: LOCK_FEE });
      await ctx.escrow.pay(pool, ZERO, E18, { value: E18 });
      await owner.setRefuseEth(true);
      await expect(owner.exec(ctx.lockerAddress, ctx.locker.interface.encodeFunctionData("claimRewards", [1]))).to.emit(ctx.locker, "PaidAsWeth");
      expect(await ctx.weth.balanceOf(await owner.getAddress())).to.equal((E18 * 9n) / 10n);
    });

    it("a pool that refuses to stake (payout pending) makes the lock revert, never a split hold", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      await ctx.escrow.setPendingStakers(1n);
      await expect(ctx.locker.connect(ctx.alice).lock(ctx.token, E18, (await now()) + DAY, pool, { value: LOCK_FEE }))
        .to.be.revertedWithCustomError(pool, "StakersPayoutPending");
    });

    it("a reverting escrow distribution never blocks unlock", async () => {
      const ctx = await loadFixture(deployLocker);
      const pool = await v2Pool(ctx, ZERO);
      const t = (await now()) + DAY;
      await ctx.locker.connect(ctx.alice).lock(ctx.token, E18, t, pool, { value: LOCK_FEE });
      await ctx.escrow.setDistributeReverts(true);
      await time.increaseTo(t);
      await expect(() => ctx.locker.connect(ctx.alice).unlock(1)).to.changeTokenBalance(ctx.token, ctx.alice, E18);
    });
  });
});
```

- [ ] **Step 3: Run the pool tests**

Run: `cd v2 && npx hardhat test test/tokenLockerV2.pools.test.ts`
Expected: all pass. For any failure: decide whether the contract or the test is wrong against the spec (`docs/superpowers/specs/2026-10-10-token-locker-v2-design.md` §2); fix the contract for contract bugs.

- [ ] **Step 4: Re-run all locker tests and the existing V2 suite**

Run: `cd v2 && npx hardhat test test/tokenLockerV2.core.test.ts test/tokenLockerV2.pools.test.ts && npx hardhat test test/factory.test.ts test/escrow.test.ts test/hook.test.ts`
Expected: all pass (the existing suites must be unaffected).

- [ ] **Step 5: Commit**

```bash
git commit -m "TokenLockerV2: pool selection and yield tests (V1 WETH+token, V2 native/ERC-20, fake pools refused, failures never block unlock)" -- v2/test/tokenLockerV2.pools.test.ts v2/contracts/TokenLockerV2.sol v2/contracts/test/MockV1StakingPool.sol v2/contracts/test/MockV1LockFactory.sol v2/contracts/test/MockLockerEscrow.sol v2/contracts/test/LockerCaller.sol
```

---

### Task 3: LP-position locks (V3 and V4)

**Files:**
- Test: `v2/test/tokenLockerV2.positions.test.ts`
- Modify (only if a test exposes a bug): `v2/contracts/TokenLockerV2.sol`

**Interfaces:**
- Consumes: `lockPosition(address,uint256,uint256) payable returns (uint256)`, `collectPositionFees(uint256,address)`, `unlockPosition(uint256)`, `positionLocks(uint256)`, `getPositionLockCount()`.

- [ ] **Step 1: The mocks**

`MockV3PositionManager` and `MockV4PositionManager` were written in Task 1 Step 4b.

- [ ] **Step 2: Write the failing position tests**

`v2/test/tokenLockerV2.positions.test.ts`:

```ts
import { expect } from "chai";
import { DAY, E18, LOCK_FEE, deployLocker, ethers, networkHelpers, now, type LockerCtx } from "./helpers/locker.js";

const { loadFixture, time } = networkHelpers;
const ZERO = ethers.ZeroAddress;

async function v3Position(ctx: LockerCtx, owner: any) {
  const id = await ctx.v3pm.nextId();
  await ctx.v3pm.mint(owner.address);
  await ctx.v3pm.connect(owner).approve(ctx.lockerAddress, id);
  return id;
}

async function v4Position(ctx: LockerCtx, owner: any) {
  const id = await ctx.v4pm.nextId();
  const key = { currency0: ZERO, currency1: await ctx.usdg.getAddress(), fee: 3000, tickSpacing: 60, hooks: ZERO };
  await ctx.v4pm.mint(owner.address, key);
  await ctx.v4pm.connect(owner).approve(ctx.lockerAddress, id);
  return id;
}

describe("TokenLockerV2 — LP positions", () => {
  it("locks a V3 position for the fee and returns it after the date", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v3Position(ctx, ctx.alice);
    const t = (await now()) + 5 * DAY;
    await expect(() => ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, t, { value: LOCK_FEE })).to.changeEtherBalance(ctx.feeWallet, LOCK_FEE);
    expect(await ctx.v3pm.ownerOf(id)).to.equal(ctx.lockerAddress);
    expect(await ctx.locker.getPositionLockCount()).to.equal(1n);
    await expect(ctx.locker.connect(ctx.alice).unlockPosition(1)).to.be.revertedWithCustomError(ctx.locker, "StillLocked");
    await time.increaseTo(t);
    await expect(ctx.locker.connect(ctx.bob).unlockPosition(1)).to.be.revertedWithCustomError(ctx.locker, "NotLockOwner");
    await ctx.locker.connect(ctx.alice).unlockPosition(1);
    expect(await ctx.v3pm.ownerOf(id)).to.equal(ctx.alice.address);
    await expect(ctx.locker.connect(ctx.alice).unlockPosition(1)).to.be.revertedWithCustomError(ctx.locker, "AlreadyWithdrawn");
  });

  it("collects a locked V3 position's fees to the owner's chosen address", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v3Position(ctx, ctx.alice);
    await ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, (await now()) + DAY, { value: LOCK_FEE });
    await ctx.token.mint(ctx.v3pm, 5n * E18);
    await ctx.usdg.mint(ctx.v3pm, 7_000_000n);
    await ctx.v3pm.setOwed(id, ctx.token, ctx.usdg, 5n * E18, 7_000_000n);
    await expect(ctx.locker.connect(ctx.bob).collectPositionFees(1, ctx.bob.address)).to.be.revertedWithCustomError(ctx.locker, "NotLockOwner");
    await ctx.locker.connect(ctx.alice).collectPositionFees(1, ctx.outsider.address);
    expect(await ctx.token.balanceOf(ctx.outsider.address)).to.equal(1_000_000n * E18 + 5n * E18);
    expect(await ctx.usdg.balanceOf(ctx.outsider.address)).to.equal(7_000_000n);
  });

  it("collects a locked V4 position's fees (native ETH included) with DECREASE_LIQUIDITY(0) + TAKE_PAIR", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v4Position(ctx, ctx.alice);
    await ctx.locker.connect(ctx.alice).lockPosition(ctx.v4pm, id, (await now()) + DAY, { value: LOCK_FEE });
    await ctx.deployer.sendTransaction({ to: await ctx.v4pm.getAddress(), value: E18 });
    await ctx.usdg.mint(ctx.v4pm, 3_000_000n);
    await ctx.v4pm.setOwed(id, E18, 3_000_000n);
    await expect(() => ctx.locker.connect(ctx.alice).collectPositionFees(1, ctx.bob.address)).to.changeEtherBalance(ctx.bob, E18);
    expect(await ctx.usdg.balanceOf(ctx.bob.address)).to.equal(3_000_000n);
    expect(await ctx.v4pm.lastRecipient()).to.equal(ctx.bob.address);
    expect(await ctx.v4pm.ownerOf(id)).to.equal(ctx.lockerAddress);
  });

  it("refuses unknown position managers and positions sent directly", async () => {
    const ctx = await loadFixture(deployLocker);
    const other = await ethers.deployContract("MockV3PositionManager");
    await other.mint(ctx.alice.address);
    await other.connect(ctx.alice).approve(ctx.lockerAddress, 1);
    await expect(ctx.locker.connect(ctx.alice).lockPosition(other, 1, (await now()) + DAY, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "UnknownPositionManager");
    const id = await v3Position(ctx, ctx.alice);
    await expect(
      ctx.v3pm.connect(ctx.alice)["safeTransferFrom(address,address,uint256)"](ctx.alice.address, ctx.lockerAddress, id),
    ).to.be.revertedWithCustomError(ctx.locker, "UnknownPositionManager");
  });

  it("refuses a past unlock date and a wrong fee", async () => {
    const ctx = await loadFixture(deployLocker);
    const id = await v3Position(ctx, ctx.alice);
    await expect(ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, (await now()) - 1, { value: LOCK_FEE })).to.be.revertedWithCustomError(ctx.locker, "UnlockInPast");
    await expect(ctx.locker.connect(ctx.alice).lockPosition(ctx.v3pm, id, (await now()) + DAY, { value: 0n })).to.be.revertedWithCustomError(ctx.locker, "IncorrectLockFee");
  });
});
```

- [ ] **Step 3: Run the position tests**

Run: `cd v2 && npx hardhat test test/tokenLockerV2.positions.test.ts`
Expected: all pass.

- [ ] **Step 4: Run every locker test together**

Run: `cd v2 && npx hardhat test test/tokenLockerV2.core.test.ts test/tokenLockerV2.pools.test.ts test/tokenLockerV2.positions.test.ts`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git commit -m "TokenLockerV2: V3 and V4 position-lock tests" -- v2/test/tokenLockerV2.positions.test.ts v2/contracts/TokenLockerV2.sol v2/contracts/test/MockV3PositionManager.sol v2/contracts/test/MockV4PositionManager.sol
```

---

### Task 4: Mainnet-fork rehearsal

**Files:**
- Create: `v2/test/fork/tokenLockerV2.fork.test.ts`

**Interfaces:**
- Consumes: the constructor (Task 1) and the Global Constraints' mainnet addresses.

- [ ] **Step 1: Write the fork test**

`v2/test/fork/tokenLockerV2.fork.test.ts`:

```ts
import { expect } from "chai";
import { network } from "hardhat";

// Against real Robinhood Chain state: BRACKETS staking into its V1 pool through the V1 factory, a V2
// launch staking into its StakingPoolV2 clone, MSIMP (a creator-fee launch) held plain, and the newest
// real V3 and V4 positions locked, their fees collected and returned. Run with
//   RH_FORK_BLOCK=<a block from the last few minutes> npx hardhat test test/fork/tokenLockerV2.fork.test.ts --network rhfork
const { ethers, networkHelpers } = await network.connect();
const { time, impersonateAccount, setBalance } = networkHelpers;

const SAFE = "0x72388d2b7ABaC743107a3251C6652B9d49C215C4";
const V1_FACTORY = "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a";
const V2_FACTORY = "0xd3D4ba9673Dea4c871361a305455EE128486Da7e";
const V2_STAKING_IMPL = "0xfdf045aeC907f04E181890042C671af5781314a0";
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const V3_PM = "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3";
const V4_PM = "0x58daec3116aae6D93017bAAea7749052E8a04fA7";
const BRACKETS = "0x5E453647539D4DD766D7C4c3D6CE589900D39415";
const BRACKETS_POOL = "0x9Ec54ecCDFb32e6e770D5A664cFf6825b0F4dE93";
const MSIMP = "0x98bAaf4Ae627782823612352d33c3f42257FF4a4";
const MSIMP_HOLDER = "0x760C17298202C701C0dAE9E520519EccD750c466";
const V2_TOKEN = "0x58756a412fDa97A5E099A636a4a27C658a28a88D";
const V2_POOL = "0x69699039F4Da501F60618391B4e5a62e0385fCb2";
const V2_HOLDER = "0x5Ef5a5300803C2e0b45D504b6Bd68C7DCE26b62b";
const FEE = 10n ** 15n;
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
const NFT = ["function ownerOf(uint256) view returns (address)", "function approve(address,uint256)", "function totalSupply() view returns (uint256)", "function tokenByIndex(uint256) view returns (uint256)"];

async function signerFor(addr: string) {
  await impersonateAccount(addr);
  await setBalance(addr, 10n ** 19n);
  return ethers.getSigner(addr);
}

describe("TokenLockerV2 on a mainnet fork", function () {
  this.timeout(600_000);

  async function deploy() {
    const [deployer] = await ethers.getSigners();
    return ethers.deployContract("TokenLockerV2", [deployer.address, SAFE, V1_FACTORY, V2_FACTORY, V2_STAKING_IMPL, WETH, V3_PM, V4_PM]);
  }

  it("stakes BRACKETS into its V1 pool via the factory and returns it", async () => {
    const locker = await deploy();
    const tester = (await ethers.getSigners())[1];
    // Fund the tester from the V1 pool's own balance (impersonated; fork only).
    const funded = new ethers.Contract(BRACKETS, [...ERC20, "function transfer(address,uint256) returns (bool)"], await signerFor(BRACKETS_POOL));
    await funded.transfer(tester.address, 10n ** 20n);
    await new ethers.Contract(BRACKETS, ERC20, tester).approve(await locker.getAddress(), 10n ** 20n);
    const unlockAt = (await time.latest()) + 3600;
    await expect(locker.connect(tester).lock(BRACKETS, 10n ** 20n, unlockAt, ethers.ZeroAddress, { value: FEE }))
      .to.emit(locker, "PoolSet").withArgs(BRACKETS, 1, BRACKETS_POOL);
    await time.increaseTo(unlockAt);
    await locker.connect(tester).unlock(1);
    expect(await new ethers.Contract(BRACKETS, ERC20, tester).balanceOf(tester.address)).to.be.gte(10n ** 20n);
  });

  it("holds MSIMP plain (creator-fee launch)", async () => {
    const locker = await deploy();
    const holder = await signerFor(MSIMP_HOLDER);
    await new ethers.Contract(MSIMP, ERC20, holder).approve(await locker.getAddress(), 10n ** 18n);
    await locker.connect(holder).lock(MSIMP, 10n ** 18n, (await time.latest()) + 60, ethers.ZeroAddress, { value: FEE });
    const [kind] = await locker.poolOf(MSIMP);
    expect(kind).to.equal(0n);
  });

  it("stakes a V2 launch token into its genuine StakingPoolV2", async () => {
    const locker = await deploy();
    const holder = await signerFor(V2_HOLDER);
    const bal = await new ethers.Contract(V2_TOKEN, ERC20, holder).balanceOf(V2_HOLDER);
    expect(bal).to.be.gt(0n);
    await new ethers.Contract(V2_TOKEN, ERC20, holder).approve(await locker.getAddress(), bal);
    const unlockAt = (await time.latest()) + 60;
    await expect(locker.connect(holder).lock(V2_TOKEN, bal, unlockAt, V2_POOL, { value: FEE }))
      .to.emit(locker, "PoolSet").withArgs(V2_TOKEN, 2, V2_POOL);
    await time.increaseTo(unlockAt);
    await locker.connect(holder).unlock(1);
    expect(await new ethers.Contract(V2_TOKEN, ERC20, holder).balanceOf(V2_HOLDER)).to.equal(bal);
  });

  for (const [label, pm] of [["V3", V3_PM], ["V4", V4_PM]] as const) {
    it(`locks the newest real ${label} position, collects its fees and returns it`, async () => {
      const locker = await deploy();
      const nft = new ethers.Contract(pm, NFT, ethers.provider);
      let id: bigint;
      if (label === "V3") {
        id = await nft.tokenByIndex((await nft.totalSupply()) - 1n);
      } else {
        const next = await new ethers.Contract(pm, ["function nextTokenId() view returns (uint256)"], ethers.provider).nextTokenId();
        id = next - 1n;
        while (id > 0n) {
          try { await nft.ownerOf(id); break; } catch { id -= 1n; }
        }
      }
      const owner = await signerFor(await nft.ownerOf(id));
      await new ethers.Contract(pm, NFT, owner).approve(await locker.getAddress(), id);
      const unlockAt = (await time.latest()) + 60;
      await locker.connect(owner).lockPosition(pm, id, unlockAt, { value: FEE });
      expect(await nft.ownerOf(id)).to.equal(await locker.getAddress());
      await locker.connect(owner).collectPositionFees(1, await owner.getAddress());
      await time.increaseTo(unlockAt);
      await locker.connect(owner).unlockPosition(1);
      expect(await nft.ownerOf(id)).to.equal(await owner.getAddress());
    });
  }
});
```

- [ ] **Step 2: Run it against a fresh fork block**

Run (bash): `cd v2 && RH_FORK_BLOCK=$(node -e "fetch('https://rpc.mainnet.chain.robinhood.com',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_blockNumber'})}).then(r=>r.json()).then(j=>console.log(parseInt(j.result,16)-20))") npx hardhat test test/fork/tokenLockerV2.fork.test.ts --network rhfork`
Expected: 5 passing. If the public RPC answers 403/429, wait and retry; do not change the test to skip.

If the V4 position's pool hook refuses the zero-liquidity call, `collectPositionFees` reverts: pick the next lower token id whose pool has no hook (`getPoolAndPositionInfo(id)` → `hooks == 0x0`), and note it in the report.

- [ ] **Step 3: Commit**

```bash
git commit -m "TokenLockerV2: mainnet-fork rehearsal (BRACKETS V1 pool, V2 pool, MSIMP plain, real V3 and V4 positions)" -- v2/test/fork/tokenLockerV2.fork.test.ts
```

---

### Task 5: Deploy script, record and handover

**Files:**
- Create: `v2/scripts/lib/locker.ts`
- Create: `v2/scripts/deployLocker.ts`
- Test: `v2/test/deployLocker.test.ts`
- Modify: `v2/README-deploy.md` (append a section)

**Interfaces:**
- Produces: `lockerArgs(chainId: number): LockerArgs`, `type LockerRecord`, `checkLocker(ethers, record): Promise<string[]>` (problems; empty = OK), and the record file `v2/scripts/deployed-locker.<network>.json` with `{ chainId, address, deployer, ownerSafe, args, block, txHash, writtenAt, buildProfile }`.

- [ ] **Step 1: Write the library**

`v2/scripts/lib/locker.ts`:

```ts
// TokenLockerV2's constructor arguments per chain and the checks a deployment must pass.
export type LockerArgs = {
  feeRecipient: string;
  v1Factory: string;
  v2Factory: string;
  v2StakingImpl: string;
  weth: string;
  v3PositionManager: string;
  v4PositionManager: string;
  ownerSafe: string;
};

export type LockerRecord = {
  chainId: number;
  address: string;
  deployer: string;
  ownerSafe: string;
  args: LockerArgs;
  block: number;
  txHash: string;
  writtenAt: string;
  buildProfile: string;
};

const SAFE_4663 = "0x72388d2b7ABaC743107a3251C6652B9d49C215C4";

export const LOCKER_ARGS: Record<number, LockerArgs> = {
  4663: {
    feeRecipient: SAFE_4663,
    v1Factory: "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a",
    v2Factory: "0xd3D4ba9673Dea4c871361a305455EE128486Da7e",
    v2StakingImpl: "0xfdf045aeC907f04E181890042C671af5781314a0",
    weth: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    v3PositionManager: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3",
    v4PositionManager: "0x58daec3116aae6D93017bAAea7749052E8a04fA7",
    ownerSafe: SAFE_4663,
  },
};

export function lockerArgs(chainId: number): LockerArgs {
  const a = LOCKER_ARGS[chainId];
  if (!a) throw new Error(`no TokenLockerV2 arguments for chain ${chainId}`);
  return a;
}

/// The constructor's argument list, in order (the deployer is the initial owner; the Safe takes over).
export function constructorArgs(deployer: string, a: LockerArgs): string[] {
  return [deployer, a.feeRecipient, a.v1Factory, a.v2Factory, a.v2StakingImpl, a.weth, a.v3PositionManager, a.v4PositionManager];
}

/// Problems with a deployed locker (empty when everything matches the record).
export async function checkLocker(ethers: any, r: LockerRecord): Promise<string[]> {
  const problems: string[] = [];
  const code = await ethers.provider.getCode(r.address);
  if (code === "0x") return [`no code at ${r.address}`];
  const l = await ethers.getContractAt("TokenLockerV2", r.address);
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const pairs: [string, string, string][] = [
    ["feeRecipient", await l.feeRecipient(), r.args.feeRecipient],
    ["v1Factory", await l.v1Factory(), r.args.v1Factory],
    ["v2Factory", await l.v2Factory(), r.args.v2Factory],
    ["v2StakingImpl", await l.v2StakingImpl(), r.args.v2StakingImpl],
    ["weth", await l.weth(), r.args.weth],
    ["v3PositionManager", await l.v3PositionManager(), r.args.v3PositionManager],
    ["v4PositionManager", await l.v4PositionManager(), r.args.v4PositionManager],
  ];
  for (const [name, got, want] of pairs) if (!eq(got, want)) problems.push(`${name} is ${got}, expected ${want}`);
  const owner: string = await l.owner();
  const pending: string = await l.pendingOwner();
  if (!eq(owner, r.ownerSafe) && !eq(pending, r.ownerSafe)) problems.push(`neither owner (${owner}) nor pendingOwner (${pending}) is the Safe ${r.ownerSafe}`);
  if ((await l.LOCK_FEE()) !== 10n ** 15n) problems.push("LOCK_FEE is not 0.001 ETH");
  if ((await l.FEE_BPS()) !== 1000n) problems.push("FEE_BPS is not 1000");
  return problems;
}
```

- [ ] **Step 2: Write the deploy script**

`v2/scripts/deployLocker.ts`:

```ts
// Deploys TokenLockerV2 from the deployer, starts the ownership handover to the Safe (Ownable2Step:
// the Safe must then call acceptOwnership), checks the result and writes the record.
//
//   npx hardhat run scripts/deployLocker.ts --network robinhood --build-profile production   (CONFIRM_MAINNET=yes)
import hre, { network } from "hardhat";
import { writeFileSync } from "node:fs";
import { checkLocker, constructorArgs, lockerArgs, type LockerRecord } from "./lib/locker.js";

const conn = await network.getOrCreate();
const { ethers } = conn;
try {
  const live = conn.networkName === "robinhood";
  if (live && process.env.CONFIRM_MAINNET !== "yes") throw new Error("refusing a live network without CONFIRM_MAINNET=yes");
  const buildProfile = hre.globalOptions.buildProfile ?? "default";
  if (live && buildProfile !== "production") throw new Error("deploy with --build-profile production (verification matches only that build)");
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const args = lockerArgs(chainId);
  const [deployer] = await ethers.getSigners();
  for (const [name, addr] of Object.entries(args)) {
    if ((await ethers.provider.getCode(addr)) === "0x" && name !== "feeRecipient") throw new Error(`${name} ${addr} has no code on chain ${chainId}`);
  }
  console.log(`deployer ${deployer.address}, balance ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} ETH`);
  const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
  const deployTx = locker.deploymentTransaction()!;
  const receipt = await deployTx.wait();
  const address = await locker.getAddress();
  console.log(`TokenLockerV2 ${address} (tx ${deployTx.hash}, block ${receipt!.blockNumber})`);
  const handover = await locker.transferOwnership(args.ownerSafe);
  await handover.wait();
  console.log(`ownership offered to the Safe ${args.ownerSafe} (tx ${handover.hash}); the Safe must call acceptOwnership()`);

  const record: LockerRecord = {
    chainId,
    address,
    deployer: deployer.address,
    ownerSafe: args.ownerSafe,
    args,
    block: receipt!.blockNumber,
    txHash: deployTx.hash,
    writtenAt: new Date().toISOString(),
    buildProfile,
  };
  const problems = await checkLocker(ethers, record);
  if (problems.length) throw new Error(`deployed but the checks failed:\n- ${problems.join("\n- ")}`);
  const path = `${hre.config.paths.root}/scripts/deployed-locker.${conn.networkName}.json`;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  console.log(`record ${path}`);
  console.log(
    `verify: npx hardhat verify etherscan --build-profile production --network ${conn.networkName} ${address} ${constructorArgs(deployer.address, args).join(" ")}`,
  );
} catch (e: any) {
  console.error(`\nDEPLOYMENT STOPPED: ${e?.message ?? e}`);
  process.exitCode = 1;
}
```

- [ ] **Step 3: Write the library test**

`v2/test/deployLocker.test.ts`:

```ts
import { expect } from "chai";
import { network } from "hardhat";
import { checkLocker, constructorArgs, lockerArgs } from "../scripts/lib/locker.js";

const { ethers } = await network.create();

describe("deployLocker library", () => {
  it("has mainnet arguments with the Safe as fee recipient and owner", () => {
    const a = lockerArgs(4663);
    expect(a.feeRecipient).to.equal("0x72388d2b7ABaC743107a3251C6652B9d49C215C4");
    expect(a.ownerSafe).to.equal(a.feeRecipient);
    expect(() => lockerArgs(1)).to.throw("no TokenLockerV2 arguments");
  });

  it("checkLocker accepts a matching deployment and names each mismatch", async () => {
    const [deployer, safe] = await ethers.getSigners();
    const stand = await Promise.all([1, 2, 3, 4, 5, 6].map(() => ethers.deployContract("MockV1LockFactory")));
    const addrs = await Promise.all(stand.map((c) => c.getAddress()));
    const args = { feeRecipient: safe.address, v1Factory: addrs[0], v2Factory: addrs[1], v2StakingImpl: addrs[2], weth: addrs[3], v3PositionManager: addrs[4], v4PositionManager: addrs[5], ownerSafe: safe.address };
    const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
    await locker.transferOwnership(safe.address);
    const record = { chainId: 31337, address: await locker.getAddress(), deployer: deployer.address, ownerSafe: safe.address, args, block: 0, txHash: "0x", writtenAt: "", buildProfile: "default" };
    expect(await checkLocker(ethers, record)).to.deep.equal([]);
    const bad = { ...record, args: { ...args, weth: addrs[0] } };
    expect((await checkLocker(ethers, bad))[0]).to.match(/^weth is /);
  });
});
```

- [ ] **Step 4: Run it**

Run: `cd v2 && npx hardhat test test/deployLocker.test.ts`
Expected: 2 passing.

- [ ] **Step 5: Dry-run the script on a local network**

Run: `cd v2 && npx hardhat run scripts/deployLocker.ts`
Expected: `DEPLOYMENT STOPPED: no TokenLockerV2 arguments for chain 31337` (proves the guard path; nothing deployed anywhere real).

- [ ] **Step 6: Document the procedure**

Append to `v2/README-deploy.md`:

```markdown
## TokenLocker V2

One locker for every new lock (V1 and V2 tokens, plain and vesting, V3 and V4 LP positions). Spec:
`docs/superpowers/specs/2026-10-10-token-locker-v2-design.md`. The current locker
(`0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF`) is not touched.

1. Fund the deployer (`MAINNET_PRIVATE_KEY`) with 0.01 ETH.
2. Rehearse on a fork: `RH_FORK_BLOCK=<recent block> npx hardhat test test/fork/tokenLockerV2.fork.test.ts --network rhfork`.
3. Deploy (operator's go-ahead only): `CONFIRM_MAINNET=yes npx hardhat run scripts/deployLocker.ts --network robinhood --build-profile production`.
   It deploys, offers ownership to the Safe, checks the immutables and writes `scripts/deployed-locker.robinhood.json`.
4. The Safe accepts in its Transaction Builder: `TokenLockerV2.acceptOwnership()` at the recorded address.
5. Verify with the printed command (Etherscan), then the same with `verify blockscout` and `verify sourcify`.
6. Run `node scripts/gen-v2-abis.mjs` from the repo root and set `tokenLockerV2Address` in
   `indexer/src/config/chains.ts` and `frontend/config/chains.ts` to the recorded address.
```

- [ ] **Step 7: Commit**

```bash
git commit -m "TokenLockerV2: deploy script with Safe handover, record and checks" -- v2/scripts/lib/locker.ts v2/scripts/deployLocker.ts v2/test/deployLocker.test.ts v2/README-deploy.md
```

---

### Task 6: Database migration

**Files:**
- Create: `indexer/migrations/2026-10-10-token-locker-v2.sql`
- Test: `indexer/src/v2/lockerMigration.sql.test.ts`

**Interfaces:**
- Produces: `token_locks.locker text not null`, unique `(chain_id, locker, lock_id)` named `token_locks_chain_locker_lock_key`, `token_locks.rewards_claimed jsonb not null default '{}'`.

- [ ] **Step 1: Write the migration**

`indexer/migrations/2026-10-10-token-locker-v2.sql`:

```sql
-- TokenLocker V2: token_locks holds both lockers' locks. Additive; run by the operator.
-- Before running, read the current keys (they were created outside the repo's migrations):
--   select conname, contype, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.token_locks'::regclass;
-- The block below drops only a UNIQUE constraint or unique index on exactly (chain_id, lock_id); if the
-- PRIMARY KEY is (chain_id, lock_id), stop and tell the developer (the plan assumes it is not).
set lock_timeout = '5s';

begin;

alter table public.token_locks add column if not exists locker text;
-- Every row so far is the current locker's; chain 2 is Robinhood Chain mainnet, chain 1 the testnet.
update public.token_locks set locker = '0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF' where locker is null and chain_id = 2;
update public.token_locks set locker = '0xb29382ba9208056bf9b2F64F64d5A7E1b0C24fC9' where locker is null and chain_id = 1;
alter table public.token_locks alter column locker set not null;

alter table public.token_locks add column if not exists rewards_claimed jsonb not null default '{}'::jsonb;

do $$
declare r record;
begin
  for r in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.token_locks'::regclass
      and con.contype = 'u'
      and (select array_agg(a.attname::text order by a.attname::text)
           from pg_attribute a
           where a.attrelid = con.conrelid and a.attnum = any(con.conkey)) = array['chain_id', 'lock_id']
  loop
    execute format('alter table public.token_locks drop constraint %I', r.conname);
  end loop;
  for r in
    select i.relname
    from pg_index x
    join pg_class i on i.oid = x.indexrelid
    where x.indrelid = 'public.token_locks'::regclass
      and x.indisunique and not x.indisprimary
      and (select array_agg(a.attname::text order by a.attname::text)
           from pg_attribute a
           where a.attrelid = x.indrelid and a.attnum = any(x.indkey)) = array['chain_id', 'lock_id']
  loop
    execute format('drop index public.%I', r.relname);
  end loop;
end $$;

alter table public.token_locks
  add constraint token_locks_chain_locker_lock_key unique (chain_id, locker, lock_id);

commit;

-- Rollback (only if nothing has written a V2 lock yet):
--   alter table public.token_locks drop constraint token_locks_chain_locker_lock_key;
--   alter table public.token_locks add constraint token_locks_chain_id_lock_id_key unique (chain_id, lock_id);
--   alter table public.token_locks drop column rewards_claimed, drop column locker;
```

First confirm the chain ids: run (read-only) `select id, slug from chains;` and check `robinhood` is 2 and `robinhood-testnet` is 1; if not, change the two `update` lines to the real ids.

- [ ] **Step 2: Write a static test of the migration**

`indexer/src/v2/lockerMigration.sql.test.ts`:

```ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql = readFileSync(new URL("../../migrations/2026-10-10-token-locker-v2.sql", import.meta.url), "utf8");
const body = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

assert.match(body, /set lock_timeout = '5s'/);
assert.match(body, /add column if not exists locker text/);
assert.match(body, /add column if not exists rewards_claimed jsonb not null default '\{\}'::jsonb/);
assert.match(body, /unique \(chain_id, locker, lock_id\)/);
assert.match(body, /0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF/);
assert.doesNotMatch(body, /drop table|truncate|delete from/i, "additive only");
assert.match(body, /not x\.indisprimary/, "never drops the primary key");
console.log("lockerMigration.sql: ok");
```

- [ ] **Step 3: Run it**

Run: `cd indexer && npx tsx src/v2/lockerMigration.sql.test.ts`
Expected: `lockerMigration.sql: ok`.

- [ ] **Step 4: Commit**

```bash
git commit -m "Migration: token_locks gains locker and rewards_claimed; key (chain_id, locker, lock_id)" -- indexer/migrations/2026-10-10-token-locker-v2.sql indexer/src/v2/lockerMigration.sql.test.ts
```

---

### Task 7: Indexer — both lockers into token_locks

**Files:**
- Modify: `scripts/gen-v2-abis.mjs` (add `tokenLockerV2` to `abis`)
- Create: `indexer/src/v2/lockerRows.ts`
- Test: `indexer/src/v2/lockerRows.test.ts`
- Modify: `indexer/src/config/chains.ts` (`tokenLockerV2Address?: \`0x${string}\``)
- Modify: `indexer/src/indexer.ts` (TokenLocker section, ~L1316–1411)

**Interfaces:**
- Consumes: Task 1 events; Task 6 columns.
- Produces: `lockedRow(chainDbId: number, locker: string, args, meta) → TokenLockRow`, `mergeRewards(prev: Record<string,string>, currencies: string[], rewards: bigint[]) → Record<string,string>`, `isApplied(prevLast: string | undefined, blockNumber: bigint, logIndex: number) → boolean`; generated `v2Abis.tokenLockerV2`.

- [ ] **Step 1: Generate the ABI**

In `scripts/gen-v2-abis.mjs`, add to the `abis` object (line ~32): `tokenLockerV2: art("TokenLockerV2"),`. Then run from the repo root: `node scripts/gen-v2-abis.mjs` (after `cd v2 && npx hardhat build`).
Expected: `wrote indexer/src/v2/generated.ts and frontend/config/v2.generated.ts`; `git diff --stat` shows only the added ABI.

- [ ] **Step 2: Write the failing row tests**

`indexer/src/v2/lockerRows.test.ts`:

```ts
import assert from "node:assert/strict";
import { isApplied, lockedRow, mergeRewards } from "./lockerRows.js";

const meta = { txHash: "0xabc", blockNumber: 10n, timestamp: 1_700_000_000n };
const row = lockedRow(2, "0x00000000000000000000000000000000000000aa", {
  lockId: 7n,
  token: "0x00000000000000000000000000000000000000bb",
  owner: "0x00000000000000000000000000000000000000cc",
  amount: 5n * 10n ** 18n,
  unlockTime: 1_800_000_000n,
  stakingPool: "0x0000000000000000000000000000000000000000",
}, meta);
assert.equal(row.locker.toLowerCase(), "0x00000000000000000000000000000000000000aa");
assert.equal(row.lock_id, "7");
assert.equal(row.amount, "5000000000000000000");
assert.equal(row.staking_pool_address, null);
assert.equal(row.unlock_time, new Date(1_800_000_000_000).toISOString());
assert.equal(row.lock_timestamp, new Date(1_700_000_000_000).toISOString());

assert.deepEqual(mergeRewards({}, ["0x0000000000000000000000000000000000000000", "0xToken"], [3n, 0n]), { "0x0000000000000000000000000000000000000000": "3" });
assert.deepEqual(mergeRewards({ "0x0000000000000000000000000000000000000000": "3" }, ["0x0000000000000000000000000000000000000000"], [4n]), { "0x0000000000000000000000000000000000000000": "7" });
assert.deepEqual(mergeRewards({ __last: "5:3" }, ["0xToken"], [2n]), { __last: "5:3", "0xtoken": "2" });
assert.equal(isApplied(undefined, 5n, 0), false);
assert.equal(isApplied("5:3", 5n, 3), true);
assert.equal(isApplied("5:3", 5n, 4), false);
assert.equal(isApplied("5:3", 4n, 9), true);
console.log("lockerRows: ok");
```

- [ ] **Step 3: Run it to see it fail**

Run: `cd indexer && npx tsx src/v2/lockerRows.test.ts`
Expected: FAIL, cannot find module `./lockerRows.js`.

- [ ] **Step 4: Write the mapping**

`indexer/src/v2/lockerRows.ts`:

```ts
// token_locks rows from TokenLocker events (V1 and V2 share Locked; V2's Unlocked/RewardsClaimed carry per-
// currency amounts, summed into rewards_claimed as { "<currency>": "<raw amount>" }).
import { getAddress, zeroAddress } from "viem";

export type LockedArgs = { lockId: bigint; token: string; owner: string; amount: bigint; unlockTime: bigint; stakingPool: string };
export type EventMeta = { txHash: string; blockNumber: bigint; timestamp: bigint };

export function lockedRow(chainDbId: number, locker: string, a: LockedArgs, m: EventMeta) {
  const pool = getAddress(a.stakingPool);
  return {
    chain_id: chainDbId,
    locker: getAddress(locker),
    lock_id: a.lockId.toString(),
    token_address: getAddress(a.token),
    owner: getAddress(a.owner),
    amount: a.amount.toString(),
    unlock_time: new Date(Number(a.unlockTime) * 1000).toISOString(),
    staking_pool_address: pool === zeroAddress ? null : pool,
    lock_tx_hash: m.txHash,
    lock_block_number: Number(m.blockNumber),
    lock_timestamp: new Date(Number(m.timestamp) * 1000).toISOString(),
  };
}

/** Adds one event's owner amounts to what a lock has been paid so far, per currency (zeros skipped). */
export function mergeRewards(prev: Record<string, string>, currencies: string[], rewards: bigint[]): Record<string, string> {
  const out: Record<string, string> = { ...prev };
  currencies.forEach((c, i) => {
    const amt = rewards[i] ?? 0n;
    if (amt === 0n) return;
    const key = c.toLowerCase();
    out[key] = (BigInt(out[key] ?? "0") + amt).toString();
  });
  return out;
}

/** Whether an event at (blockNumber, logIndex) was already merged, given the stored "<block>:<logIndex>" (`__last`). */
export function isApplied(prevLast: string | undefined, blockNumber: bigint, logIndex: number): boolean {
  if (!prevLast) return false;
  const [b, i] = prevLast.split(":").map((x) => BigInt(x));
  return blockNumber < b || (blockNumber === b && BigInt(logIndex) <= i);
}
```

- [ ] **Step 5: Run the test**

Run: `cd indexer && npx tsx src/v2/lockerRows.test.ts`
Expected: `lockerRows: ok`. Add `&& tsx src/v2/lockerRows.test.ts && tsx src/v2/lockerMigration.sql.test.ts` to the `test:v2` script in `indexer/package.json`.

- [ ] **Step 6: Wire it into the indexer**

In `indexer/src/config/chains.ts` add to the chain type `tokenLockerV2Address?: \`0x${string}\`;` (next to `tokenLockerAddress`). Leave it unset in the configs until Task 9.

In `indexer/src/indexer.ts`, inside the TokenLocker section:
1. In the V1 `Locked` upsert, add `locker: getAddress(cfg.tokenLockerAddress)` and change `onConflict` to `"chain_id,locker,lock_id"`; in the V1 schedule `update` and the V1 `Unlocked` update add `.eq("locker", getAddress(cfg.tokenLockerAddress))`.
2. After the V1 block, add the V2 block:

```ts
  // --- 9b. TokenLocker V2 (same table, its own locker address) ---
  if (cfg.tokenLockerV2Address) {
    const lockerV2 = getAddress(cfg.tokenLockerV2Address);
    const logs = await client.getLogs({
      address: lockerV2,
      events: (v2Abis.tokenLockerV2 as Abi).filter((x: any) => x.type === "event" && ["Locked", "Unlocked", "RewardsClaimed", "VestingScheduleCreated"].includes(x.name)) as any,
      fromBlock,
      toBlock,
    });
    for (const log of logs as any[]) {
      const block = await getBlock(log.blockNumber!);
      const meta = { txHash: log.transactionHash!, blockNumber: log.blockNumber!, timestamp: block.timestamp };
      if (log.eventName === "Locked") {
        const { error } = await supabase.from("token_locks").upsert(lockedRow(chainRow.id, lockerV2, log.args, meta), { onConflict: "chain_id,locker,lock_id" });
        if (error) console.error(`[${cfg.slug}] token_locks V2 upsert error:`, error);
      } else if (log.eventName === "VestingScheduleCreated") {
        const ids = (await client.readContract({ address: lockerV2, abi: v2Abis.tokenLockerV2 as Abi, functionName: "getScheduleLockIds", args: [log.args.scheduleId] })) as bigint[];
        for (let i = 0; i < ids.length; i++) {
          await supabase.from("token_locks").update({ schedule_id: log.args.scheduleId.toString(), schedule_index: i })
            .eq("chain_id", chainRow.id).eq("locker", lockerV2).eq("lock_id", ids[i].toString());
        }
      } else if (log.eventName === "Unlocked" || log.eventName === "RewardsClaimed") {
        const { data: prev } = await supabase.from("token_locks").select("rewards_claimed")
          .eq("chain_id", chainRow.id).eq("locker", lockerV2).eq("lock_id", log.args.lockId.toString()).maybeSingle();
        const stored = (prev?.rewards_claimed as Record<string, string>) ?? {};
        // A re-run of the same block range must not add the same event twice.
        if (isApplied(stored.__last, log.blockNumber, log.logIndex)) continue;
        const rewards_claimed = mergeRewards(stored, log.args.currencies, log.args.rewards);
        rewards_claimed.__last = `${log.blockNumber}:${log.logIndex}`;
        const patch: Record<string, unknown> = { rewards_claimed };
        if (log.eventName === "Unlocked") {
          Object.assign(patch, { withdrawn: true, unlock_tx_hash: meta.txHash, unlock_block_number: Number(meta.blockNumber), unlock_timestamp: new Date(Number(meta.timestamp) * 1000).toISOString() });
        }
        const { error } = await supabase.from("token_locks").update(patch)
          .eq("chain_id", chainRow.id).eq("locker", lockerV2).eq("lock_id", log.args.lockId.toString());
        if (error) console.error(`[${cfg.slug}] token_locks V2 ${log.eventName} error:`, error);
      }
    }
  }
```

Imports to add at the top of `indexer.ts`: `import { isApplied, lockedRow, mergeRewards } from "./v2/lockerRows.js";` and `v2Abis` from `./v2/generated.js` (if not already imported), `type Abi` from viem.

- [ ] **Step 7: Typecheck and test**

Run: `cd indexer && npx tsx src/v2/lockerRows.test.ts && npm run -s test:v2 && cd .. && npx tsc --noEmit --skipLibCheck --module nodenext --moduleResolution nodenext --target es2022 --strict --types node indexer/src/indexer.ts`
Expected: tests pass; no type errors in the lines you changed.

- [ ] **Step 8: Commit**

```bash
git commit -m "Indexer: TokenLocker V2 events into token_locks (locker column, per-currency rewards_claimed)" -- scripts/gen-v2-abis.mjs indexer/src/v2/generated.ts frontend/config/v2.generated.ts indexer/src/v2/lockerRows.ts indexer/src/v2/lockerRows.test.ts indexer/src/config/chains.ts indexer/src/indexer.ts indexer/package.json
```

---

### Task 8: Lock page — new locks to V2, both lockers managed

**Files:**
- Modify: `frontend/config/chains.ts` (`tokenLockerV2Address?: \`0x${string}\``)
- Modify: `frontend/lib/tokenLockerApi.ts`
- Modify: `frontend/app/[chain]/lock/page.tsx`
- Modify: `frontend/components/lock/NFTLockPanel.tsx`

**Interfaces:**
- Consumes: `v2Abis.tokenLockerV2` (Task 7), the `locker` column (Task 6).
- Produces: `TokenLockRow.locker: string`, `TokenLockRow.rewards_claimed: Record<string,string> | null`; `getStakingPoolForToken` unchanged signature (`{ pool, kind }`), but for `kind: "v2"` it now returns the launch's StakingPoolV2 address (`launches.staking_pool_address`) as `pool`.

- [ ] **Step 1: Config and API**

`frontend/config/chains.ts`: add `tokenLockerV2Address?: \`0x${string}\`;` beside `tokenLockerAddress` (unset until Task 9).

`frontend/lib/tokenLockerApi.ts`:
- Add `locker: string;` and `rewards_claimed: Record<string, string> | null;` to `TokenLockRow`.
- In `getStakingPoolForToken`, select `staking_pool_address` too, and for `row.version === 2` return `{ pool: row.staking_pool_address ?? null, kind: "v2" }`.

- [ ] **Step 2: Lock page — which locker**

In `frontend/app/[chain]/lock/page.tsx`:

```ts
import { v2Abis } from "@/config/v2.generated";
// …
const lockerV1 = chainConfig.tokenLockerAddress;
const lockerV2 = chainConfig.tokenLockerV2Address;
// New locks go to V2 once it is configured; until then the page keeps using V1 exactly as today.
const lockerAddress = lockerV2 ?? lockerV1;
const lockerAbi = (lockerV2 ? v2Abis.tokenLockerV2 : tokenLockerAbi) as typeof tokenLockerAbi;
```

Use `lockerAddress`/`lockerAbi` for `LOCK_FEE`, the allowance read, `approve` and the lock/lockVesting writes. For V2 the last argument is `v2StakingPool`:

```ts
const v2Pool = poolKind === "v2" ? (detectedStakingPool as `0x${string}` | null) ?? ZERO : ZERO;
const poolArg = lockerV2 ? v2Pool : ((detectedStakingPool as `0x${string}` | null) ?? ZERO);
```

and the message for `poolKind === "v2"` becomes, when `lockerV2` is set: "Ignition X V2 token: staked into its pool while locked — earns its pair currency (ETH, USDG, …)."

- [ ] **Step 3: Lock page — per-lock routing and yield**

In the lock row component (around the existing `useWriteContract` for `claimRewards`/`unlock`, ~L700):

```ts
const isV2 = lockerV2 !== undefined && lock.locker?.toLowerCase() === lockerV2.toLowerCase();
const address = (isV2 ? lockerV2 : lockerV1)!;
const abi = (isV2 ? v2Abis.tokenLockerV2 : tokenLockerAbi) as typeof tokenLockerAbi;
```

and send `claimRewards`/`unlock` to `address` with `abi`. For V2 locks read `pendingRewards(lockId)` → `[currencies, net]` and render one line per non-zero currency: symbol `ETH` for the zero address, otherwise read `symbol()`/`decimals()` with `useReadContracts` and format with `formatUnits`.

- [ ] **Step 4: Position locks**

In `frontend/components/lock/NFTLockPanel.tsx`: when `chain.tokenLockerV2Address` is set, lock new positions through V2 `lockPosition(positionManager, tokenId, unlockTime)` with the V3 or V4 manager the user picks (add a two-option select: "Uniswap V3" = `chain.positionManagerAddress`, "Uniswap V4" = `chain.v4PositionManager`), list V2 position locks by reading `getPositionLockCount()` and `positionLocks(i)` from V2 alongside the existing V1 reads, and send `collectPositionFees`/`unlockPosition` to the locker that holds each.

- [ ] **Step 5: Typecheck and look**

Run: `cd frontend && npx tsc --noEmit -p .`
Expected: exit 0.
Then start the dev server (preview `ignitionx-frontend-v2`), open `/4663/lock`, and check the page renders with no console errors; with `tokenLockerV2Address` unset it must behave exactly as before (V1).

- [ ] **Step 6: Commit**

```bash
git commit -m "Lock page: new locks to TokenLocker V2 (when configured), both lockers managed, yield per currency, V3/V4 position locks" -- frontend/config/chains.ts frontend/lib/tokenLockerApi.ts "frontend/app/[chain]/lock/page.tsx" frontend/components/lock/NFTLockPanel.tsx
```

---

### Task 9: Mainnet go-live (operator-driven)

**Files:**
- Modify: `indexer/src/config/chains.ts`, `frontend/config/chains.ts` (the address)
- Create (by the deploy): `v2/scripts/deployed-locker.robinhood.json`

This task needs the operator: each mainnet or production step waits for their explicit go-ahead.

- [ ] **Step 1:** Fork rehearsal green (Task 4) on a block from the last minutes.
- [ ] **Step 2 (operator go-ahead):** `cd v2 && CONFIRM_MAINNET=yes npx hardhat run scripts/deployLocker.ts --network robinhood --build-profile production`. Expected: address, `ownership offered to the Safe`, record written, no check problems.
- [ ] **Step 3 (operator):** Safe Transaction Builder → `acceptOwnership()` on the recorded address. Then `node -e` read `owner()` = the Safe.
- [ ] **Step 4:** Verify: the printed `verify etherscan` command, then `verify blockscout` and `verify sourcify` with the same arguments. Expected: verified on robin.etherscan.io.
- [ ] **Step 5 (operator):** run `indexer/migrations/2026-10-10-token-locker-v2.sql` (after the key check in its header).
- [ ] **Step 6:** Set `tokenLockerV2Address` to the recorded address in both chain configs; `node scripts/gen-v2-abis.mjs`; commit:

```bash
git commit -m "TokenLocker V2 live: address in the indexer and site configs" -- indexer/src/config/chains.ts frontend/config/chains.ts v2/scripts/deployed-locker.robinhood.json indexer/src/v2/generated.ts frontend/config/v2.generated.ts
```

- [ ] **Step 7 (operator):** on the server: `git pull`, restart the indexer, rebuild and restart the site. Then a first real lock of 1 MSIMP and of a small V2 token amount through the page; check the rows in `token_locks` carry `locker` = the new address.
```
