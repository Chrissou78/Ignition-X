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
    event FeeRecipientUpdated(address indexed newRecipient);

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

        // First lock on this token wires the staking pool (and it's
        // immutable for this token afterward — every lock on the same
        // token shares the same aggregate staked position, so a later lock
        // can't retroactively add/change/remove staking for earlier ones).
        if (address(pool.stakingPool) == address(0) && stakingPool != address(0)) {
            if (address(IStakingPool(stakingPool).stakingToken()) != token) revert StakingPoolTokenMismatch();
            pool.stakingPool = IStakingPool(stakingPool);
        }

        // Measure what actually landed here rather than trusting `amount`
        // verbatim — a fee-on-transfer/deflationary token can deliver less
        // than requested, and recording the untaxed amount as this lock's
        // principal would silently overstate `pool.totalLocked` against
        // this contract's real balance, eventually leaving a LATER unlock
        // unable to pay out its full principal. Recording the real delta
        // keeps every lock's principal always fully backed by an actual
        // balance, for any ERC-20 this contract accepts.
        uint256 balBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();

        _harvest(token, pool);

        if (address(pool.stakingPool) != address(0)) {
            IERC20(token).forceApprove(address(pool.stakingPool), received);
            pool.stakingPool.stake(received);
        }

        lockId = locks.length;
        locks.push(
            Lock({
                token: token,
                owner: msg.sender,
                amount: received,
                unlockTime: unlockTime,
                wethPerTokenPaid: pool.wethPerTokenStored,
                tokenPerTokenPaid: pool.tokenPerTokenStored,
                withdrawn: false
            })
        );
        pool.totalLocked += received;

        emit Locked(lockId, token, msg.sender, received, unlockTime, address(pool.stakingPool));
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

        (amount0, amount1) = IPositionManager(l.positionManager).collect(
            IPositionManager.CollectParams({tokenId: l.tokenId, recipient: recipient, amount0Max: type(uint128).max, amount1Max: type(uint128).max})
        );

        emit NFTFeesCollected(nftLockId, recipient, amount0, amount1);
    }

    /// @notice After unlockTime, returns the LP position NFT itself to its
    ///         owner. No platform fee here — unlike ERC-20 locks, this
    ///         contract never custodies or harvests the position's yield on
    ///         the owner's behalf (see `collectNFTFees`), so there's no
    ///         reward stream for a fee to apply to.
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
