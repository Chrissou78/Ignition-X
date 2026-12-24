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

    /// @notice Fixed at deployment, in the chain's native currency: 0.001 ether on Robinhood Chain, set per
    ///         chain so it is the same money.
    uint256 public immutable LOCK_FEE;
    uint256 public constant FEE_BPS = 1000;
    uint256 private constant BPS = 10_000;
    uint256 private constant PRECISION = 1e36;
    uint256 public constant MAX_TRANCHES = 60;
    address private constant NATIVE = address(0);
    /// @dev Gas forwarded to a reward currency (transfer, balanceOf) or to a native-ETH recipient: enough for any
    ///      honest token or wallet, too little for one that tries to burn the caller's gas.
    uint256 private constant PAYOUT_GAS = 300_000;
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

    /// @notice The V1 launch factory, or the zero address on a chain without V1 launches (no lookup is made).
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
    /// @notice Reward fees (10%) whose transfer to the fee recipient failed, per currency; see withdrawOwedFees.
    mapping(address currency => uint256) public feesOwed;
    /// @dev Reward payouts to a lock's owner whose transfer failed (a paused token, a frozen owner), per
    ///      lock and currency index; see withdrawOwed.
    mapping(uint256 lockId => mapping(uint256 currencyIndex => uint256)) private _owed;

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
    event RewardOwed(uint256 indexed lockId, address currency, uint256 amount);
    event FeeOwed(address currency, uint256 amount);
    event OwedPaid(uint256 indexed lockId, address currency, uint256 amount);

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
    error ScheduleNotFound();

    constructor(
        address admin,
        address feeRecipient_,
        address v1Factory_,
        address v2Factory_,
        address v2StakingImpl_,
        address weth_,
        address v3PositionManager_,
        address v4PositionManager_,
        uint256 lockFee_
    ) Ownable(admin) {
        if (
            feeRecipient_ == address(0) || v2Factory_ == address(0) || v2StakingImpl_ == address(0)
                || weth_ == address(0) || v3PositionManager_ == address(0) || v4PositionManager_ == address(0)
        ) revert ZeroAddress();
        if (lockFee_ == 0) revert ZeroAmount();
        LOCK_FEE = lockFee_;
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

        (uint256[] memory net, uint256[] memory fees) = _payRewards(lockId, p.currencies, earned, l.owner);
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
        (uint256[] memory net, uint256[] memory fees) = _payRewards(lockId, p.currencies, earned, l.owner);
        emit RewardsClaimed(lockId, p.currencies, net, fees);
    }

    /// @notice Pays a lock's owner what an earlier unlock or claim could not send (a paused reward token,
    ///         a frozen owner). Works after the lock is withdrawn; never touches principal.
    function withdrawOwed(uint256 lockId) external nonReentrant {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        Lock storage l = locks[lockId];
        if (l.owner != msg.sender) revert NotLockOwner();
        address[] storage currencies = _pools[l.token].currencies;
        bool any;
        for (uint256 i = 0; i < currencies.length; i++) {
            uint256 amount = _owed[lockId][i];
            if (amount == 0) continue;
            any = true;
            _owed[lockId][i] = 0;
            _send(currencies[i], msg.sender, amount);
            emit OwedPaid(lockId, currencies[i], amount);
        }
        if (!any) revert NothingToClaim();
    }

    /// @notice Anyone may push the fees that could not be sent to the fee recipient (a frozen fee wallet)
    ///         to whoever the fee recipient is now.
    function withdrawOwedFees(address currency) external nonReentrant {
        uint256 amount = feesOwed[currency];
        if (amount == 0) revert NothingToClaim();
        feesOwed[currency] = 0;
        _send(currency, feeRecipient, amount);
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
        uint256[] memory gross = _grossRewards(lockId, l, p);
        net = new uint256[](gross.length);
        for (uint256 i = 0; i < gross.length; i++) {
            net[i] = gross[i] - (gross[i] * FEE_BPS) / BPS;
        }
    }

    /// @notice What unlock() would pay right now: the principal and, per currency, the yield net of the
    ///         10% fee and the fee itself (same pool-side inclusion as pendingRewards). Zeros once withdrawn.
    function previewUnlock(uint256 lockId)
        external
        view
        returns (uint256 principal, address[] memory currencies, uint256[] memory net, uint256[] memory fees)
    {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        Lock storage l = locks[lockId];
        TokenPool storage p = _pools[l.token];
        principal = l.withdrawn ? 0 : l.amount;
        currencies = p.currencies;
        uint256[] memory gross = _grossRewards(lockId, l, p);
        net = new uint256[](gross.length);
        fees = new uint256[](gross.length);
        for (uint256 i = 0; i < gross.length; i++) {
            fees[i] = (gross[i] * FEE_BPS) / BPS;
            net[i] = gross[i] - fees[i];
        }
    }

    /// @notice What a lock is owed from payouts that failed (see withdrawOwed), per currency.
    function owedOf(uint256 lockId) external view returns (address[] memory currencies, uint256[] memory amounts) {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        TokenPool storage p = _pools[locks[lockId].token];
        currencies = p.currencies;
        amounts = new uint256[](currencies.length);
        for (uint256 i = 0; i < amounts.length; i++) {
            amounts[i] = _owed[lockId][i];
        }
    }

    /// @notice A vesting schedule's progress: what is still locked, what is withdrawn, and when the next
    ///         tranche matures (0 once every tranche is withdrawn). Same shape as the V1 locker's.
    function getScheduleSummary(uint256 scheduleId)
        external
        view
        returns (address token, address owner, uint256 totalAmount, uint256 withdrawnAmount, uint256 tranches, uint256 nextUnlockTime)
    {
        if (scheduleId == 0 || scheduleId >= nextScheduleId) revert ScheduleNotFound();
        uint256[] storage ids = _scheduleLockIds[scheduleId];
        tranches = ids.length;
        for (uint256 i = 0; i < ids.length; i++) {
            Lock storage l = locks[ids[i]];
            if (i == 0) {
                token = l.token;
                owner = l.owner;
            }
            totalAmount += l.amount;
            if (l.withdrawn) withdrawnAmount += l.amount;
            else if (nextUnlockTime == 0 || l.unlockTime < nextUnlockTime) nextUnlockTime = l.unlockTime;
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
        // No V1 on this chain. Calling the zero address would succeed with no return data, and decoding that
        // reverts outside the try, so it is not called at all.
        if (v1Factory == address(0)) return address(0);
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

    /// @dev Claims from the pool and credits what actually arrived, per currency, per locked unit. Never
    ///      reverts and never blocks a claim or an unlock: any failure (pool paused, a payout pending,
    ///      nothing to claim, or a reward currency whose `balanceOf` reverts, returns garbage or burns more
    ///      than PAYOUT_GAS) skips this round only and emits HarvestSkipped. The pool's `claim` is only
    ///      called once every "before" balance has been read, so a claim never lands unaccounted for that
    ///      reason. (If a currency's balance is readable before the claim but not after, what arrived stays
    ///      in this contract unbooked; the principal is unaffected.)
    function _harvest(address token, TokenPool storage p) private {
        if (p.kind == PoolKind.None || p.totalLocked == 0) return;
        uint256 n = p.currencies.length;
        uint256[] memory before = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            (bool readable, uint256 bal) = _tryBalanceOf(p.currencies[i]);
            if (!readable) {
                emit HarvestSkipped(token, p.pool);
                return;
            }
            before[i] = bal;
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
            (bool readable, uint256 nowBal) = _tryBalanceOf(p.currencies[i]);
            if (!readable) {
                emit HarvestSkipped(token, p.pool);
                return;
            }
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

    /// @dev A lock's yield per currency before the fee: what is booked plus its pro rata share of what the
    ///      pool holds for this contract but has not paid yet. Zeros for a withdrawn lock.
    function _grossRewards(uint256 lockId, Lock storage l, TokenPool storage p) private view returns (uint256[] memory gross) {
        uint256 n = p.currencies.length;
        gross = new uint256[](n);
        if (l.withdrawn || n == 0) return gross;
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
            gross[i] = ((rpu - _paidPerUnit[lockId][i]) * l.amount) / PRECISION;
        }
    }

    function _settlePaid(uint256 lockId, TokenPool storage p) private {
        for (uint256 i = 0; i < p.rewardPerUnit.length; i++) {
            _paidPerUnit[lockId][i] = p.rewardPerUnit[i];
        }
    }

    /// @dev Pays the owner and the fee recipient. A leg that cannot be sent (a paused token, a frozen
    ///      address) is booked as owed instead of reverting, so a payout can never block an unlock.
    function _payRewards(uint256 lockId, address[] storage currencies, uint256[] memory amounts, address to)
        private
        returns (uint256[] memory net, uint256[] memory fees)
    {
        uint256 n = amounts.length;
        net = new uint256[](n);
        fees = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            if (amounts[i] == 0) continue;
            address currency = currencies[i];
            fees[i] = (amounts[i] * FEE_BPS) / BPS;
            net[i] = amounts[i] - fees[i];
            if (fees[i] > 0 && !_trySend(currency, feeRecipient, fees[i])) {
                feesOwed[currency] += fees[i];
                emit FeeOwed(currency, fees[i]);
            }
            if (net[i] > 0 && !_trySend(currency, to, net[i])) {
                _owed[lockId][i] += net[i];
                emit RewardOwed(lockId, currency, net[i]);
            }
        }
    }

    /// @dev Native ETH goes by call; a recipient that refuses it gets WETH instead. An ERC-20 goes by a
    ///      low-level transfer that reports failure (call failed, ran out of PAYOUT_GAS, or returned false)
    ///      instead of reverting. A token call is capped at PAYOUT_GAS, so a reward currency that burns gas
    ///      or reverts only fails its own leg: the caller books it as owed (RewardOwed / FeeOwed), it is
    ///      never lost and never blocks principal.
    function _trySend(address currency, address to, uint256 amount) private returns (bool ok) {
        if (currency == NATIVE) {
            _send(currency, to, amount);
            return true;
        }
        bytes memory data = abi.encodeCall(IERC20.transfer, (to, amount));
        uint256 retSize;
        uint256 retVal;
        uint256 gasCap = PAYOUT_GAS;
        assembly ("memory-safe") {
            ok := call(gasCap, currency, 0, add(data, 0x20), mload(data), 0, 0x20)
            retSize := returndatasize()
            retVal := mload(0)
        }
        if (ok) ok = retSize == 0 ? currency.code.length > 0 : (retSize >= 32 && retVal == 1);
    }

    /// @dev Native ETH goes by call (capped at PAYOUT_GAS, so a recipient that burns gas cannot starve the
    ///      fallback); a recipient that refuses it gets WETH instead, so a payout never blocks an unlock or a
    ///      claim. An ERC-20 uses SafeERC20 (reverting): only for the owed withdrawals.
    function _send(address currency, address to, uint256 amount) private {
        if (currency == NATIVE) {
            (bool ok,) = to.call{value: amount, gas: PAYOUT_GAS}("");
            if (!ok) {
                IWETH9Like(weth).deposit{value: amount}();
                IERC20(weth).safeTransfer(to, amount);
                emit PaidAsWeth(to, amount);
            }
        } else {
            IERC20(currency).safeTransfer(to, amount);
        }
    }

    /// @dev This contract's balance of a reward currency, or ok = false when it cannot be read: a capped
    ///      staticcall (PAYOUT_GAS) for an ERC-20, so a token whose `balanceOf` reverts, burns gas or returns
    ///      nothing never blocks the caller. Native ETH is `address(this).balance`.
    function _tryBalanceOf(address currency) private view returns (bool ok, uint256 bal) {
        if (currency == NATIVE) return (true, address(this).balance);
        bytes memory data = abi.encodeCall(IERC20.balanceOf, (address(this)));
        uint256 retSize;
        uint256 gasCap = PAYOUT_GAS;
        assembly ("memory-safe") {
            ok := staticcall(gasCap, currency, add(data, 0x20), mload(data), 0, 0x20)
            retSize := returndatasize()
            bal := mload(0)
        }
        ok = ok && retSize >= 32;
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
