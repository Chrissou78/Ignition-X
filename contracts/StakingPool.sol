// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IUniswapV3Pool} from "./interfaces/IUniswapV3Pool.sol";
import {OracleLibrary} from "./libraries/OracleLibrary.sol";

interface IFeeLocker {
    function collectAndDistribute(uint256 positionId) external;
}

/// @title StakingPool
/// @notice One per launched token. Receives WETH + project-token fee rewards
///         from FeeLocker (creators receive nothing under this design).
///         WETH and half the token reward distribute directly to stakers;
///         the other half of the token reward is quarantined in a bonus
///         reserve, redeemable only by converting a staker's *pending WETH
///         reward* (never external capital) into tokens at 10% better than
///         a 10-minute TWAP. Converted WETH goes to treasury; bonus tokens
///         auto-restake with a 7 day lock.
contract StakingPool is Ownable2Step {
    using SafeERC20 for IERC20;

    uint256 private constant PRECISION = 1e18;
    uint16 private constant BPS_DENOMINATOR = 10000;
    uint16 public constant MAX_BONUS_RESERVE_BPS = 5000; // hardcoded ceiling, never owner-adjustable

    uint16 public constant BONUS_BPS = 1000;              // 10% better than TWAP — fixed
    uint32 public constant TWAP_WINDOW = 10 minutes;       // fixed
    uint256 public constant BONUS_LOCK_DURATION = 7 days;  // fixed

    IERC20 public immutable stakingToken;
    IERC20 public immutable weth;
    IUniswapV3Pool public immutable pool;

    address public treasury;

    // owner-adjustable, capped: bonusReserveBps <= MAX_BONUS_RESERVE_BPS
    uint16 public stakerShareBps = 5000;
    uint16 public bonusReserveBps = 5000;

    mapping(address => bool) public isFeeder;

    address public feeLocker;
    uint256 public feeLockerPositionId;
    bool private _initialized;

    uint256 public wethPerTokenStored;
    uint256 public tokenPerTokenStored;
    uint256 public totalStaked;

    uint256 public pendingWethBeforeFirstStake;
    uint256 public pendingTokenRewardBeforeFirstStake;

    uint256 public bonusReserve;

    struct UserInfo {
        uint256 staked;
        uint256 wethPerTokenPaid;
        uint256 tokenPerTokenPaid;
        uint256 pendingWeth;
        uint256 pendingToken;
    }

    struct Lock {
        uint128 amount;
        uint64 unlockAt;
    }

    mapping(address => UserInfo) public userInfo;
    mapping(address => Lock[]) public locks;
    mapping(address => uint256) public lockHead;
    mapping(address => uint256) public totalLocked;

    event Initialized(address feeLocker, uint256 positionId);
    event Staked(address indexed user, uint256 amount);
    event Unstaked(address indexed user, uint256 amount);
    event RewardNotified(uint256 wethAmount, uint256 tokenToRewards, uint256 tokenToBonusReserve);
    event Claimed(address indexed user, uint256 wethAmount, uint256 tokenAmount);
    event BonusConverted(address indexed user, uint256 wethConverted, uint256 tokensOut, uint64 unlockAt);
    event TreasuryUpdated(address indexed newTreasury);
    event FeederUpdated(address indexed feeder, bool allowed);
    event TokenSplitUpdated(uint16 stakerShareBps, uint16 bonusReserveBps);

    error ZeroAmount();
    error ZeroAddress();
    error InsufficientBalance();
    error BonusReserveInsufficient();
    error NothingToClaim();
    error NotFeeder();
    error AmountTooLarge();
    error AlreadyInitialized();
    error InvalidBps();
    error BonusShareTooHigh();

    modifier onlyFeeder() {
        if (!isFeeder[msg.sender]) revert NotFeeder();
        _;
    }

    constructor(
        address _stakingToken,
        address _weth,
        address _pool,
        address _treasury,
        address _owner
    ) Ownable(_owner) {
        if (_stakingToken == address(0) || _weth == address(0) || _pool == address(0) || _treasury == address(0)) {
            revert ZeroAddress();
        }
        stakingToken = IERC20(_stakingToken);
        weth = IERC20(_weth);
        pool = IUniswapV3Pool(_pool);
        treasury = _treasury;
    }

    // ---------------------------------------------------------------
    // One-time wiring, called by LaunchFactory right after deployment
    // ---------------------------------------------------------------

    function initialize(address _feeLocker, uint256 _positionId) external onlyOwner {
        if (_initialized) revert AlreadyInitialized();
        if (_feeLocker == address(0)) revert ZeroAddress();
        feeLocker = _feeLocker;
        feeLockerPositionId = _positionId;
        isFeeder[_feeLocker] = true;
        _initialized = true;
        emit Initialized(_feeLocker, _positionId);
    }

    // ---------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------

    function setTreasury(address _treasury) external onlyOwner {
        if (_treasury == address(0)) revert ZeroAddress();
        treasury = _treasury;
        emit TreasuryUpdated(_treasury);
    }

    function setFeeder(address feeder, bool allowed) external onlyOwner {
        isFeeder[feeder] = allowed;
        emit FeederUpdated(feeder, allowed);
    }

    /// @notice Adjust the staker/bonus split of incoming token rewards.
    /// bonusReserveBps is hard-capped at MAX_BONUS_RESERVE_BPS — the owner
    /// can never route more than half of the token reward away from direct
    /// staker payouts.
    function setTokenSplit(uint16 _stakerShareBps, uint16 _bonusReserveBps) external onlyOwner {
        if (_stakerShareBps + _bonusReserveBps != BPS_DENOMINATOR) revert InvalidBps();
        if (_bonusReserveBps > MAX_BONUS_RESERVE_BPS) revert BonusShareTooHigh();
        stakerShareBps = _stakerShareBps;
        bonusReserveBps = _bonusReserveBps;
        emit TokenSplitUpdated(_stakerShareBps, _bonusReserveBps);
    }

    function rescueForeignToken(address token, address to, uint256 amount) external onlyOwner {
        require(token != address(stakingToken) && token != address(weth), "cannot rescue pool assets");
        IERC20(token).safeTransfer(to, amount);
    }

    // ---------------------------------------------------------------
    // Reward intake — called by FeeLocker. Effects-before-interactions so
    // this stays safe when triggered via the auto-harvest hook below, which
    // calls into FeeLocker from inside stake/unstake/claim/convertToBonus.
    // ---------------------------------------------------------------

    function notifyReward(uint256 wethAmount, uint256 tokenAmount) external onlyFeeder {
        uint256 tokenToRewards = (tokenAmount * stakerShareBps) / BPS_DENOMINATOR;
        uint256 tokenToBonus = tokenAmount - tokenToRewards;

        if (totalStaked == 0) {
            pendingWethBeforeFirstStake += wethAmount;
            pendingTokenRewardBeforeFirstStake += tokenToRewards;
        } else {
            if (wethAmount > 0) wethPerTokenStored += (wethAmount * PRECISION) / totalStaked;
            if (tokenToRewards > 0) tokenPerTokenStored += (tokenToRewards * PRECISION) / totalStaked;
        }
        bonusReserve += tokenToBonus;

        if (wethAmount > 0) weth.safeTransferFrom(msg.sender, address(this), wethAmount);
        if (tokenAmount > 0) stakingToken.safeTransferFrom(msg.sender, address(this), tokenAmount);

        emit RewardNotified(wethAmount, tokenToRewards, tokenToBonus);
    }

    // ---------------------------------------------------------------
    // Auto-harvest: rides on user actions instead of relying purely on a
    // keeper. Wrapped in try/catch so a harvest failure never blocks the
    // user's own transaction.
    // ---------------------------------------------------------------

    function _tryHarvest() internal {
        if (!_initialized) return;
        try IFeeLocker(feeLocker).collectAndDistribute(feeLockerPositionId) {} catch {}
    }

    // ---------------------------------------------------------------
    // Staking
    // ---------------------------------------------------------------

    function stake(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _tryHarvest();

        UserInfo storage u = userInfo[msg.sender];
        _settle(msg.sender);

        stakingToken.safeTransferFrom(msg.sender, address(this), amount);

        bool firstStaker = totalStaked == 0;
        totalStaked += amount;

        if (firstStaker) {
            if (pendingWethBeforeFirstStake > 0) {
                wethPerTokenStored += (pendingWethBeforeFirstStake * PRECISION) / totalStaked;
                pendingWethBeforeFirstStake = 0;
            }
            if (pendingTokenRewardBeforeFirstStake > 0) {
                tokenPerTokenStored += (pendingTokenRewardBeforeFirstStake * PRECISION) / totalStaked;
                pendingTokenRewardBeforeFirstStake = 0;
            }
        }

        u.staked += amount;
        emit Staked(msg.sender, amount);
    }

    function unstake(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _tryHarvest();
        _sweepExpiredLocks(msg.sender);

        UserInfo storage u = userInfo[msg.sender];
        uint256 free = u.staked - totalLocked[msg.sender];
        if (amount > free) revert InsufficientBalance();

        _settle(msg.sender);
        u.staked -= amount;
        totalStaked -= amount;
        stakingToken.safeTransfer(msg.sender, amount);
        emit Unstaked(msg.sender, amount);
    }

    function claim() external {
        _tryHarvest();
        _settle(msg.sender);

        UserInfo storage u = userInfo[msg.sender];
        uint256 wethAmt = u.pendingWeth;
        uint256 tokenAmt = u.pendingToken;
        if (wethAmt == 0 && tokenAmt == 0) revert NothingToClaim();

        u.pendingWeth = 0;
        u.pendingToken = 0;
        if (wethAmt > 0) weth.safeTransfer(msg.sender, wethAmt);
        if (tokenAmt > 0) stakingToken.safeTransfer(msg.sender, tokenAmt);
        emit Claimed(msg.sender, wethAmt, tokenAmt);
    }

    // ---------------------------------------------------------------
    // Bonus conversion — pending WETH reward only, never external capital
    // ---------------------------------------------------------------

    function convertToBonus(uint256 wethAmount) external {
        if (wethAmount == 0) revert ZeroAmount();
        _tryHarvest();
        _settle(msg.sender);

        UserInfo storage u = userInfo[msg.sender];
        if (wethAmount > u.pendingWeth) revert InsufficientBalance();

        uint256 tokensOut = _quoteBonusTokens(wethAmount);
        if (tokensOut == 0 || tokensOut > bonusReserve) revert BonusReserveInsufficient();

        u.pendingWeth -= wethAmount;
        bonusReserve -= tokensOut;

        u.staked += tokensOut;
        totalStaked += tokensOut;

        _addLock(msg.sender, tokensOut);

        weth.safeTransfer(treasury, wethAmount);

        emit BonusConverted(msg.sender, wethAmount, tokensOut, uint64(block.timestamp + BONUS_LOCK_DURATION));
    }

    // ---------------------------------------------------------------
    // Internal accounting
    // ---------------------------------------------------------------

    function _settle(address account) internal {
        UserInfo storage u = userInfo[account];
        u.pendingWeth = _earnedWeth(account);
        u.pendingToken = _earnedToken(account);
        u.wethPerTokenPaid = wethPerTokenStored;
        u.tokenPerTokenPaid = tokenPerTokenStored;
    }

    function _earnedWeth(address account) internal view returns (uint256) {
        UserInfo storage u = userInfo[account];
        return u.pendingWeth + (u.staked * (wethPerTokenStored - u.wethPerTokenPaid)) / PRECISION;
    }

    function _earnedToken(address account) internal view returns (uint256) {
        UserInfo storage u = userInfo[account];
        return u.pendingToken + (u.staked * (tokenPerTokenStored - u.tokenPerTokenPaid)) / PRECISION;
    }

    function _addLock(address user, uint256 amount) internal {
        locks[user].push(Lock({amount: uint128(amount), unlockAt: uint64(block.timestamp + BONUS_LOCK_DURATION)}));
        totalLocked[user] += amount;
    }

    function _sweepExpiredLocks(address user) internal {
        Lock[] storage l = locks[user];
        uint256 i = lockHead[user];
        uint256 len = l.length;
        uint256 freed = 0;
        while (i < len && l[i].unlockAt <= block.timestamp) {
            freed += l[i].amount;
            unchecked { i++; }
        }
        if (freed > 0) {
            totalLocked[user] -= freed;
            lockHead[user] = i;
        }
    }

    function _quoteBonusTokens(uint256 wethAmount) internal view returns (uint256) {
        if (wethAmount == 0) return 0;
        if (wethAmount > type(uint128).max) revert AmountTooLarge();

        (int24 avgTick, ) = OracleLibrary.consult(address(pool), TWAP_WINDOW);

        uint256 fairTokens = OracleLibrary.getQuoteAtTick(
            avgTick,
            uint128(wethAmount),
            address(weth),
            address(stakingToken)
        );

        return (fairTokens * (BPS_DENOMINATOR + BONUS_BPS)) / BPS_DENOMINATOR;
    }

    // ---------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------

    function pendingRewards(address account) external view returns (uint256 wethAmt, uint256 tokenAmt) {
        return (_earnedWeth(account), _earnedToken(account));
    }

    function freeBalance(address account) external view returns (uint256) {
        UserInfo storage u = userInfo[account];
        Lock[] storage l = locks[account];
        uint256 i = lockHead[account];
        uint256 len = l.length;
        uint256 locked = totalLocked[account];
        while (i < len && l[i].unlockAt <= block.timestamp) {
            locked -= l[i].amount;
            unchecked { i++; }
        }
        return u.staked - locked;
    }

    function quoteBonusTokens(uint256 wethAmount) external view returns (uint256) {
        return _quoteBonusTokens(wethAmount);
    }

    function getLocks(address account) external view returns (Lock[] memory) {
        return locks[account];
    }
}
