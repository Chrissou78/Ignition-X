// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IStakingPool {
    function stakingToken() external view returns (IERC20);
    function weth() external view returns (IERC20);
    function stake(uint256 amount) external;
    function unstake(uint256 amount) external;
    function claim() external;
    function pendingRewards(address account) external view returns (uint256 wethAmt, uint256 tokenAmt);
}

/// @dev Matches Uniswap V3's NonfungiblePositionManager (and same-shaped
///      forks) closely enough for the two calls this contract needs — pull
///      the position in/out via the standard ERC-721 `safeTransferFrom`, and
///      let the position's owner `collect()` its accrued trading fees
///      without needing to unlock the position itself.
interface IPositionManager {
    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function collect(CollectParams calldata params) external returns (uint256 amount0, uint256 amount1);

    function safeTransferFrom(address from, address to, uint256 tokenId) external;

    /// @dev Only token0/token1 are used — the rest of Uniswap V3's tuple is
    ///      ignored, but the full shape must be declared for the call to
    ///      decode. Needed because collect() now lands the fees HERE first
    ///      so the platform cut can be split off, which means this contract
    ///      has to know which two ERC-20s it just received.
    function positions(uint256 tokenId)
        external
        view
        returns (
            uint96 nonce,
            address operator,
            address token0,
            address token1,
            uint24 fee,
            int24 tickLower,
            int24 tickUpper,
            uint128 liquidity,
            uint256 feeGrowthInside0LastX128,
            uint256 feeGrowthInside1LastX128,
            uint128 tokensOwed0,
            uint128 tokensOwed1
        );
}

/// @title TokenLocker
/// @notice lock.hoodxchange.com's backing contract — locks any ERC-20 token
///         for a chosen duration. If the caller supplies a matching
///         StakingPool (verified against the token, not trusted blindly —
///         see `lock()`), the locked balance is staked there for the
///         duration and the yield is shared with the locker, same as a
///         normal staker would earn; a lock with no staking pool just holds
///         the balance (works for any token, not only HoodXchange launches).
/// @dev The staking pool address is supplied by the caller rather than
///      auto-discovered, because each launched token's pool lives in
///      whichever LaunchFactory *generation* launched it (there have been
///      several — StakingUpgrade, BondingCurveUpgrade, etc. — each with its
///      own separate on-chain storage), so there is no single factory this
///      contract could always ask. The frontend already has this mapping
///      via the indexer (fee_locker_positions.staking_pool_address); this
///      contract just verifies whatever it's given actually stakes the
///      right token before using it.
/// @dev Multiple locks on the same token share ONE aggregate position in
///      that token's StakingPool (StakingPool only knows "this locker
///      contract staked X", not which lock any of it belongs to) — reward
///      attribution per lock is done with the exact same reward-per-token
///      checkpoint accounting StakingPool itself uses internally, scoped
///      per token here instead of per staker.
contract TokenLocker is Ownable2Step, ReentrancyGuard, IERC721Receiver {
    using SafeERC20 for IERC20;

    uint256 private constant PRECISION = 1e18;
    uint16 private constant BPS_DENOMINATOR = 10000;
    uint16 public constant FEE_BPS = 1000; // 10% of REWARDS ONLY at unlock — principal is never touched
    uint256 public constant LOCK_FEE = 0.001 ether; // flat, per lock (token or NFT), paid upfront

    address public feeRecipient;

    struct TokenPool {
        IStakingPool stakingPool; // zero if this token has never been staked here (plain hold)
        uint256 totalLocked; // sum of every active (not yet withdrawn) lock's amount, for this token
        uint256 wethPerTokenStored;
        uint256 tokenPerTokenStored;
    }
    mapping(address => TokenPool) public tokenPools;

    struct Lock {
        address token;
        address owner;
        uint256 amount;
        uint256 unlockTime;
        uint256 wethPerTokenPaid;
        uint256 tokenPerTokenPaid;
        bool withdrawn;
    }
    Lock[] public locks; // index 0 unused, ids start at 1

    /// @notice Bounded so a schedule can never be created with so many
    ///         tranches that the creating transaction exceeds the block gas
    ///         limit (which would just waste the caller's gas), and so
    ///         getScheduleLockIds stays cheap to read.
    uint256 public constant MAX_TRANCHES = 60;

    uint256 public nextScheduleId = 1; // 0 is reserved for "not part of a schedule"
    mapping(uint256 => uint256) public lockScheduleId; // lockId => scheduleId (0 = standalone lock)
    mapping(uint256 => uint256[]) private _scheduleLockIds; // scheduleId => its tranche lockIds, in maturity order

    /// @dev LP position NFTs (e.g. Uniswap V3) never route through
    ///      StakingPool at all — they're just held for the duration and
    ///      returned, same as a plain-hold ERC-20 lock. The owner can still
    ///      collect the position's own accrued trading fees at any time via
    ///      `collectNFTFees` without needing to unlock it early.
    struct NFTLock {
        address positionManager;
        uint256 tokenId;
        address owner;
        uint256 unlockTime;
        bool withdrawn;
    }
    NFTLock[] public nftLocks; // index 0 unused, ids start at 1

    event Locked(uint256 indexed lockId, address indexed token, address indexed owner, uint256 amount, uint256 unlockTime, address stakingPool);
    event Unlocked(uint256 indexed lockId, uint256 principal, uint256 wethReward, uint256 tokenReward, uint256 wethFee, uint256 tokenFee);
    event NFTLocked(uint256 indexed nftLockId, address indexed positionManager, uint256 indexed tokenId, address owner, uint256 unlockTime);
    event NFTUnlocked(uint256 indexed nftLockId);
    event NFTFeesCollected(uint256 indexed nftLockId, address indexed recipient, uint256 amount0, uint256 amount1);
    event RewardsClaimed(uint256 indexed lockId, uint256 wethReward, uint256 tokenReward, uint256 wethFee, uint256 tokenFee);
    event FeeRecipientUpdated(address indexed newRecipient);
    event VestingScheduleCreated(uint256 indexed scheduleId, address indexed token, address indexed owner, uint256 totalAmount, uint256 tranches, uint256 firstUnlockTime, uint256 interval);

    error ZeroAmount();
    error ZeroAddress();
    error UnlockInPast();
    error StakingPoolTokenMismatch();
    error NotLockOwner();
    error StillLocked();
    error AlreadyWithdrawn();
    error LockNotFound();
    error IncorrectLockFee();
    error FeeTransferFailed();
    error InvalidTrancheCount();
    error ZeroInterval();
    error AmountTooSmall();
    error ScheduleNotFound();
    error NothingToClaim();

    constructor(address _admin, address _feeRecipient) Ownable(_admin) {
        if (_feeRecipient == address(0)) revert ZeroAddress();
        feeRecipient = _feeRecipient;
        locks.push(); // burn index 0 so lockId is 1-indexed, same convention as DividendDistributor's distributions
        nftLocks.push(); // same convention, separate id space from `locks`
    }

    /// @dev Forwards the flat per-lock ETH fee to feeRecipient. Reverts
    ///      rather than silently keeping the ETH stuck in this contract if
    ///      the recipient is a contract that rejects plain transfers.
    function _collectLockFee() internal {
        if (msg.value != LOCK_FEE) revert IncorrectLockFee();
        (bool sent, ) = feeRecipient.call{value: msg.value}("");
        if (!sent) revert FeeTransferFailed();
    }

    /// @notice Locks `amount` of `token` until `unlockTime`. Pass
    ///         `stakingPool` as address(0) to just hold the balance; pass a
    ///         real StakingPool to also stake it for yield over the lock's
    ///         duration — it MUST report `stakingToken() == token`, checked
    ///         on-chain, not assumed from what the frontend claims. Requires
    ///         exactly `LOCK_FEE` (0.001 ETH) alongside the call.
    function lock(address token, uint256 amount, uint256 unlockTime, address stakingPool) external payable nonReentrant returns (uint256 lockId) {
        if (token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (unlockTime <= block.timestamp) revert UnlockInPast();
        _collectLockFee();

        TokenPool storage pool = tokenPools[token];
        _wireStakingPool(token, pool, stakingPool);

        uint256 received = _pullAndStake(token, pool, amount);
        lockId = _recordLock(token, received, unlockTime, pool, 0);
    }

    /// @notice Locks `totalAmount` as a VESTING SCHEDULE: `tranches` equal
    ///         parts, the first unlocking at `firstUnlockTime` and each
    ///         subsequent one `interval` seconds later (e.g. 10 tranches,
    ///         30 days apart = 10% released per month). Each tranche is an
    ///         ordinary lock under the hood — identical accounting, and
    ///         each is unlocked individually via unlock() as it matures.
    /// @dev Built as N real sub-locks rather than one lock with a release
    ///      curve, deliberately: partial release would mean a lock's
    ///      `amount` shrinking over time, which the per-token reward
    ///      checkpoint math (wethPerTokenPaid / pool.totalLocked) is not
    ///      built for. It's also the economically correct model — a
    ///      later tranche genuinely stays staked longer, so it genuinely
    ///      earns more yield than an earlier one.
    /// @dev The flat LOCK_FEE is charged ONCE for the whole schedule, not
    ///      per tranche — vesting is the behaviour worth encouraging over
    ///      a single cliff, so it shouldn't cost 10x to do the right thing.
    function lockVesting(
        address token,
        uint256 totalAmount,
        uint256 firstUnlockTime,
        uint256 interval,
        uint256 tranches,
        address stakingPool
    ) external payable nonReentrant returns (uint256 scheduleId) {
        if (token == address(0)) revert ZeroAddress();
        if (totalAmount == 0) revert ZeroAmount();
        if (tranches == 0 || tranches > MAX_TRANCHES) revert InvalidTrancheCount();
        // A multi-tranche schedule with no spacing is just a single lock
        // wearing a disguise — reject it rather than silently creating N
        // locks that all mature in the same second.
        if (tranches > 1 && interval == 0) revert ZeroInterval();
        if (firstUnlockTime <= block.timestamp) revert UnlockInPast();
        _collectLockFee();

        TokenPool storage pool = tokenPools[token];
        _wireStakingPool(token, pool, stakingPool);

        // Pull and stake the full amount ONCE, then split what actually
        // arrived — cheaper than N transfers, and (for a fee-on-transfer
        // token) taxed once rather than once per tranche.
        uint256 received = _pullAndStake(token, pool, totalAmount);
        if (received < tranches) revert AmountTooSmall(); // every tranche needs at least 1 wei

        scheduleId = nextScheduleId++;
        uint256 perTranche = received / tranches;
        uint256 distributed;
        for (uint256 i = 0; i < tranches; i++) {
            // The final tranche absorbs the integer-division remainder, so
            // the parts sum to exactly `received`. Without this, dust would
            // be staked and counted in pool.totalLocked while belonging to
            // no lock at all — permanently unwithdrawable.
            uint256 amt = i == tranches - 1 ? received - distributed : perTranche;
            distributed += amt;
            uint256 lockId = _recordLock(token, amt, firstUnlockTime + i * interval, pool, scheduleId);
            _scheduleLockIds[scheduleId].push(lockId);
        }

        emit VestingScheduleCreated(scheduleId, token, msg.sender, received, tranches, firstUnlockTime, interval);
    }

    /// @dev First lock on a token wires its staking pool, and it's immutable
    ///      for that token afterward — every lock on the same token shares
    ///      one aggregate staked position, so a later lock can't
    ///      retroactively add/change/remove staking for earlier ones.
    function _wireStakingPool(address token, TokenPool storage pool, address stakingPool) internal {
        if (address(pool.stakingPool) == address(0) && stakingPool != address(0)) {
            if (address(IStakingPool(stakingPool).stakingToken()) != token) revert StakingPoolTokenMismatch();
            pool.stakingPool = IStakingPool(stakingPool);
        }
    }

    /// @dev Measures what actually landed here rather than trusting `amount`
    ///      verbatim — a fee-on-transfer/deflationary token can deliver less
    ///      than requested, and recording the untaxed amount as principal
    ///      would silently overstate `pool.totalLocked` against this
    ///      contract's real balance, eventually leaving a LATER unlock
    ///      unable to pay out in full. Harvests before staking so no lock is
    ///      created against stale reward numbers.
    function _pullAndStake(address token, TokenPool storage pool, uint256 amount) internal returns (uint256 received) {
        uint256 balBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        received = IERC20(token).balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();

        _harvest(token, pool);

        if (address(pool.stakingPool) != address(0)) {
            IERC20(token).forceApprove(address(pool.stakingPool), received);
            pool.stakingPool.stake(received);
        }
    }

    /// @dev Appends one lock and books its share into pool.totalLocked.
    ///      Checkpoints at the pool's CURRENT reward-per-token values, so a
    ///      brand-new lock never claims yield that accrued before it existed.
    function _recordLock(
        address token,
        uint256 amount,
        uint256 unlockTime,
        TokenPool storage pool,
        uint256 scheduleId
    ) internal returns (uint256 lockId) {
        lockId = locks.length;
        locks.push(
            Lock({
                token: token,
                owner: msg.sender,
                amount: amount,
                unlockTime: unlockTime,
                wethPerTokenPaid: pool.wethPerTokenStored,
                tokenPerTokenPaid: pool.tokenPerTokenStored,
                withdrawn: false
            })
        );
        pool.totalLocked += amount;
        if (scheduleId != 0) lockScheduleId[lockId] = scheduleId;

        emit Locked(lockId, token, msg.sender, amount, unlockTime, address(pool.stakingPool));
    }

    /// @notice After unlockTime, returns the full principal plus 90% of
    ///         whatever yield this lock earned (0 if the lock was never
    ///         staked) to the lock's owner; 10% of the yield only — never
    ///         the principal — goes to feeRecipient.
    function unlock(uint256 lockId) external nonReentrant {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        Lock storage l = locks[lockId];
        if (l.owner != msg.sender) revert NotLockOwner();
        if (l.withdrawn) revert AlreadyWithdrawn();
        if (block.timestamp < l.unlockTime) revert StillLocked();

        TokenPool storage pool = tokenPools[l.token];
        _harvest(l.token, pool);

        uint256 wethEarned = ((pool.wethPerTokenStored - l.wethPerTokenPaid) * l.amount) / PRECISION;
        uint256 tokenEarned = ((pool.tokenPerTokenStored - l.tokenPerTokenPaid) * l.amount) / PRECISION;

        l.withdrawn = true;
        pool.totalLocked -= l.amount;

        if (address(pool.stakingPool) != address(0)) {
            pool.stakingPool.unstake(l.amount);
        }

        uint256 wethFee = (wethEarned * FEE_BPS) / BPS_DENOMINATOR;
        uint256 tokenFee = (tokenEarned * FEE_BPS) / BPS_DENOMINATOR;
        uint256 wethNet = wethEarned - wethFee;
        uint256 tokenNet = tokenEarned - tokenFee;

        if (address(pool.stakingPool) != address(0) && wethNet + wethFee > 0) {
            IERC20 wethToken = pool.stakingPool.weth();
            if (wethFee > 0) wethToken.safeTransfer(feeRecipient, wethFee);
            if (wethNet > 0) wethToken.safeTransfer(l.owner, wethNet);
        }

        // Principal + net token-side reward travel together — same token.
        if (tokenFee > 0) IERC20(l.token).safeTransfer(feeRecipient, tokenFee);
        IERC20(l.token).safeTransfer(l.owner, l.amount + tokenNet);

        emit Unlocked(lockId, l.amount, wethNet, tokenNet, wethFee, tokenFee);
    }

    /// @notice Takes this lock's accrued staking rewards WITHOUT unlocking —
    ///         the principal stays locked and staked. 10% of the rewards goes
    ///         to feeRecipient, exactly as at unlock: every reward withdrawal
    ///         pays the fee, whenever it happens.
    /// @dev Before this existed, unlock() was the only payout path, so a
    ///      12-month lock meant 12 months before touching a single wei of
    ///      yield even though it had already accrued.
    /// @dev The checkpoint advance below is what makes this safe to call
    ///      repeatedly: it moves this lock's paid-markers up to the pool's
    ///      current stored values, so the rewards just paid out can never be
    ///      claimed a second time here OR again at unlock(). unlock() then
    ///      naturally only pays whatever accrued since the last claim.
    function claimRewards(uint256 lockId) external nonReentrant {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        Lock storage l = locks[lockId];
        if (l.owner != msg.sender) revert NotLockOwner();
        if (l.withdrawn) revert AlreadyWithdrawn();

        TokenPool storage pool = tokenPools[l.token];
        _harvest(l.token, pool);

        uint256 wethEarned = ((pool.wethPerTokenStored - l.wethPerTokenPaid) * l.amount) / PRECISION;
        uint256 tokenEarned = ((pool.tokenPerTokenStored - l.tokenPerTokenPaid) * l.amount) / PRECISION;
        if (wethEarned == 0 && tokenEarned == 0) revert NothingToClaim();

        // CEI — settle the checkpoints before any transfer goes out.
        l.wethPerTokenPaid = pool.wethPerTokenStored;
        l.tokenPerTokenPaid = pool.tokenPerTokenStored;

        uint256 wethFee = (wethEarned * FEE_BPS) / BPS_DENOMINATOR;
        uint256 tokenFee = (tokenEarned * FEE_BPS) / BPS_DENOMINATOR;
        uint256 wethNet = wethEarned - wethFee;
        uint256 tokenNet = tokenEarned - tokenFee;

        if (address(pool.stakingPool) != address(0) && wethEarned > 0) {
            IERC20 wethToken = pool.stakingPool.weth();
            if (wethFee > 0) wethToken.safeTransfer(feeRecipient, wethFee);
            if (wethNet > 0) wethToken.safeTransfer(l.owner, wethNet);
        }
        // Token-side rewards are paid from harvested balance sitting in this
        // contract, NOT from the staked principal — _harvest claims rewards
        // here without staking them, so principal is never drawn on.
        if (tokenFee > 0) IERC20(l.token).safeTransfer(feeRecipient, tokenFee);
        if (tokenNet > 0) IERC20(l.token).safeTransfer(l.owner, tokenNet);

        emit RewardsClaimed(lockId, wethNet, tokenNet, wethFee, tokenFee);
    }

    // ---------------------------------------------------------------
    // LP position NFTs (e.g. Uniswap V3) — plain hold + fee collection,
    // no StakingPool involvement at all.
    // ---------------------------------------------------------------

    /// @notice Locks a single LP position NFT (from `positionManager`,
    ///         identified by `tokenId`) until `unlockTime`. Requires exactly
    ///         `LOCK_FEE` (0.001 ETH) alongside the call. The position is
    ///         just held and returned at unlock — its own accrued trading
    ///         fees can be pulled out anytime via `collectNFTFees` without
    ///         waiting for `unlockTime`.
    function lockNFT(address positionManager, uint256 tokenId, uint256 unlockTime) external payable nonReentrant returns (uint256 nftLockId) {
        if (positionManager == address(0)) revert ZeroAddress();
        if (unlockTime <= block.timestamp) revert UnlockInPast();
        _collectLockFee();

        IPositionManager(positionManager).safeTransferFrom(msg.sender, address(this), tokenId);

        nftLockId = nftLocks.length;
        nftLocks.push(
            NFTLock({positionManager: positionManager, tokenId: tokenId, owner: msg.sender, unlockTime: unlockTime, withdrawn: false})
        );

        emit NFTLocked(nftLockId, positionManager, tokenId, msg.sender, unlockTime);
    }

    /// @notice Lets the lock's owner pull the position's own accrued
    ///         trading fees at any time — the position itself stays locked
    ///         until `unlockTime` regardless. `recipient` is the owner's
    ///         choice of where the fees land (usually their own wallet).
    function collectNFTFees(uint256 nftLockId, address recipient) external nonReentrant returns (uint256 amount0, uint256 amount1) {
        NFTLock storage l = _getNFTLock(nftLockId);
        if (l.owner != msg.sender) revert NotLockOwner();
        if (l.withdrawn) revert AlreadyWithdrawn();
        if (recipient == address(0)) revert ZeroAddress();

        (, , address token0, address token1, , , , , , , , ) = IPositionManager(l.positionManager).positions(l.tokenId);

        // Collect to THIS contract rather than straight to the recipient, so
        // the platform cut can be split off — every reward withdrawal pays
        // FEE_BPS, and LP trading fees are no exception. Balance deltas
        // rather than collect()'s return values: a fee-on-transfer token in
        // the pair would deliver less than reported, and paying out the
        // reported figure would overdraw the contract.
        uint256 before0 = IERC20(token0).balanceOf(address(this));
        uint256 before1 = IERC20(token1).balanceOf(address(this));

        IPositionManager(l.positionManager).collect(
            IPositionManager.CollectParams({tokenId: l.tokenId, recipient: address(this), amount0Max: type(uint128).max, amount1Max: type(uint128).max})
        );

        uint256 got0 = IERC20(token0).balanceOf(address(this)) - before0;
        uint256 got1 = IERC20(token1).balanceOf(address(this)) - before1;

        uint256 fee0 = (got0 * FEE_BPS) / BPS_DENOMINATOR;
        uint256 fee1 = (got1 * FEE_BPS) / BPS_DENOMINATOR;
        amount0 = got0 - fee0;
        amount1 = got1 - fee1;

        if (fee0 > 0) IERC20(token0).safeTransfer(feeRecipient, fee0);
        if (fee1 > 0) IERC20(token1).safeTransfer(feeRecipient, fee1);
        if (amount0 > 0) IERC20(token0).safeTransfer(recipient, amount0);
        if (amount1 > 0) IERC20(token1).safeTransfer(recipient, amount1);

        emit NFTFeesCollected(nftLockId, recipient, amount0, amount1);
    }

    /// @notice After unlockTime, returns the LP position NFT itself to its
    ///         owner. No fee on the position itself — it's principal, and
    ///         principal is never touched. The 10% applies only to the
    ///         REWARDS side, taken in collectNFTFees.
    function unlockNFT(uint256 nftLockId) external nonReentrant {
        NFTLock storage l = _getNFTLock(nftLockId);
        if (l.owner != msg.sender) revert NotLockOwner();
        if (l.withdrawn) revert AlreadyWithdrawn();
        if (block.timestamp < l.unlockTime) revert StillLocked();

        l.withdrawn = true;
        IPositionManager(l.positionManager).safeTransferFrom(address(this), l.owner, l.tokenId);

        emit NFTUnlocked(nftLockId);
    }

    function _getNFTLock(uint256 nftLockId) internal view returns (NFTLock storage) {
        if (nftLockId == 0 || nftLockId >= nftLocks.length) revert LockNotFound();
        return nftLocks[nftLockId];
    }

    /// @dev Required by IERC721Receiver so `safeTransferFrom` into this
    ///      contract succeeds. Accepts unconditionally — the only NFTs this
    ///      contract ever ends up holding are ones a caller deliberately
    ///      locked via `lockNFT`, its lifecycle is fully caller-controlled,
    ///      and it never trusts an NFT's contract for anything beyond the
    ///      two calls `lockNFT`/`unlockNFT`/`collectNFTFees` make.
    function onERC721Received(address, address, uint256, bytes calldata) external pure override returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    /// @dev Pulls whatever's currently claimable from the underlying
    ///      StakingPool (if any) and folds it into this token's
    ///      reward-per-token accumulators — the exact same math
    ///      StakingPool.notifyReward uses internally, just scoped to this
    ///      token's aggregate locked amount instead of a global stake.
    ///      Called before every balance-changing operation (new lock,
    ///      unlock) so no lock can be created or settled against stale
    ///      numbers.
    /// @dev Both external calls into the staking pool are wrapped in
    ///      try/catch deliberately: a harvest is a nice-to-have (it only
    ///      settles yield), never a precondition for `unlock()` returning
    ///      principal. If the underlying pool ever reverts here for any
    ///      reason, this just skips that round's harvest instead of
    ///      blocking every lock on this token from being unlocked at all.
    function _harvest(address token, TokenPool storage pool) internal {
        if (address(pool.stakingPool) == address(0) || pool.totalLocked == 0) return;

        uint256 pendingWeth;
        uint256 pendingToken;
        try pool.stakingPool.pendingRewards(address(this)) returns (uint256 w, uint256 t) {
            pendingWeth = w;
            pendingToken = t;
        } catch {
            return;
        }
        if (pendingWeth == 0 && pendingToken == 0) return;

        IERC20 wethToken = pool.stakingPool.weth();
        uint256 wethBefore = wethToken.balanceOf(address(this));
        uint256 tokenBefore = IERC20(token).balanceOf(address(this));

        try pool.stakingPool.claim() {
            uint256 wethReceived = wethToken.balanceOf(address(this)) - wethBefore;
            uint256 tokenReceived = IERC20(token).balanceOf(address(this)) - tokenBefore;

            if (wethReceived > 0) pool.wethPerTokenStored += (wethReceived * PRECISION) / pool.totalLocked;
            if (tokenReceived > 0) pool.tokenPerTokenStored += (tokenReceived * PRECISION) / pool.totalLocked;
        } catch {
            // Skip this round's harvest — see dev note above.
        }
    }

    // ---------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------

    function getLockCount() external view returns (uint256) {
        return locks.length == 0 ? 0 : locks.length - 1;
    }

    function getNFTLockCount() external view returns (uint256) {
        return nftLocks.length == 0 ? 0 : nftLocks.length - 1;
    }

    /// @notice Every tranche lockId in a vesting schedule, in maturity order.
    function getScheduleLockIds(uint256 scheduleId) external view returns (uint256[] memory) {
        if (scheduleId == 0 || scheduleId >= nextScheduleId) revert ScheduleNotFound();
        return _scheduleLockIds[scheduleId];
    }

    /// @notice Rolled-up progress for a vesting schedule — what's still
    ///         locked, what has already been withdrawn, and when the next
    ///         tranche matures (0 if every tranche is already withdrawn).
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

    /// @notice Read-only preview of what unlock() would pay out right now
    ///         (as of the last harvest — may understate slightly if the
    ///         underlying pool has unharvested rewards this call doesn't
    ///         simulate claiming). Reverts on an unknown lockId.
    function previewUnlock(uint256 lockId) external view returns (uint256 wethNet, uint256 tokenNet, uint256 wethFee, uint256 tokenFee) {
        if (lockId == 0 || lockId >= locks.length) revert LockNotFound();
        Lock storage l = locks[lockId];
        TokenPool storage pool = tokenPools[l.token];

        uint256 wethPerToken = pool.wethPerTokenStored;
        uint256 tokenPerToken = pool.tokenPerTokenStored;
        if (address(pool.stakingPool) != address(0) && pool.totalLocked > 0) {
            (uint256 pendingWeth, uint256 pendingToken) = pool.stakingPool.pendingRewards(address(this));
            wethPerToken += (pendingWeth * PRECISION) / pool.totalLocked;
            tokenPerToken += (pendingToken * PRECISION) / pool.totalLocked;
        }

        uint256 wethEarned = ((wethPerToken - l.wethPerTokenPaid) * l.amount) / PRECISION;
        uint256 tokenEarned = ((tokenPerToken - l.tokenPerTokenPaid) * l.amount) / PRECISION;
        wethFee = (wethEarned * FEE_BPS) / BPS_DENOMINATOR;
        tokenFee = (tokenEarned * FEE_BPS) / BPS_DENOMINATOR;
        wethNet = wethEarned - wethFee;
        tokenNet = tokenEarned - tokenFee;
    }

    // ---------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------

    function setFeeRecipient(address _feeRecipient) external onlyOwner {
        if (_feeRecipient == address(0)) revert ZeroAddress();
        feeRecipient = _feeRecipient;
        emit FeeRecipientUpdated(_feeRecipient);
    }
}
