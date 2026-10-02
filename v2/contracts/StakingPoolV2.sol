// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {RewardReceiverBase} from "./RewardReceiverBase.sol";
import {IIgnitionXEscrow, IStakingPoolV2} from "./interfaces/IIgnitionXEscrow.sol";

/// @title StakingPoolV2
/// @notice One per launch (an EIP-1167 clone). Holders stake the launched token and earn the launch's
///         Stakers share of fees in the pair token, pro rata to their stake at the moment each reward
///         arrives. Rewards are only ever pulled by the staker.
/// @dev Rewards arrive in lumps from FeeEscrowV2 and are credited instantly, as in V1's StakingPool:
///      there is no streaming period. That means someone who stakes just before a `distribute` shares
///      in everything accrued since the previous one; this is V1's accepted behaviour, kept on purpose.
///      Each reward is spread over the stake in place when it lands with a reward-per-share accumulator
///      scaled by 1e36; the division remainder is carried into the next reward, so the pool as a whole
///      loses nothing to rounding. Each account's `earned` is floored, so per-account dust (at most one
///      unit per account per checkpoint) stays in the pool.
contract StakingPoolV2 is IStakingPoolV2, RewardReceiverBase {
    using SafeERC20 for IERC20;

    uint256 private constant PRECISION = 1e36;

    IERC20 public stakingToken;
    uint256 public totalStaked;
    mapping(address account => uint256) public balanceOf;

    /// @notice Cumulative reward per staked unit, scaled by 1e36.
    uint256 public rewardPerShare;
    /// @dev The part of the last reward (scaled) that did not divide evenly over the stake.
    uint256 private _remainder;
    mapping(address account => uint256) private _paidPerShare;
    mapping(address account => uint256) private _stored;

    error ZeroAmount();
    error InsufficientStake();

    event Staked(address indexed account, uint256 amount);
    event Unstaked(address indexed account, uint256 amount);
    event RewardSentToPlatform(address indexed feeWallet, uint256 amount);

    constructor(address factory_, address escrow_) RewardReceiverBase(factory_, escrow_) {}

    /// @notice Factory only, once per clone, in the launch transaction.
    function initialize(address stakingToken_, Currency rewardCurrency_) external {
        if (stakingToken_ == address(0)) revert ZeroAddress();
        _initializeReceiver(rewardCurrency_);
        stakingToken = IERC20(stakingToken_);
    }

    function stake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _checkpoint(msg.sender);
        balanceOf[msg.sender] += amount;
        totalStaked += amount;
        stakingToken.safeTransferFrom(msg.sender, address(this), amount);
        emit Staked(msg.sender, amount);
    }

    function unstake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 bal = balanceOf[msg.sender];
        if (amount > bal) revert InsufficientStake();
        _checkpoint(msg.sender);
        balanceOf[msg.sender] = bal - amount;
        totalStaked -= amount;
        stakingToken.safeTransfer(msg.sender, amount);
        emit Unstaked(msg.sender, amount);
    }

    /// @notice Pay out everything the caller has earned so far. Unstaking does not forfeit rewards.
    function claim() external nonReentrant {
        _claim(msg.sender);
    }

    /// @notice Same, paid to `to`: lets a contract staker that cannot receive the reward currency
    ///         (for example one that rejects ETH) send it somewhere that can.
    function claim(address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        _claim(to);
    }

    /// @notice Escrow only. Spreads `amount` over the current stake.
    function notifyReward(uint256 amount) external payable nonReentrant {
        _checkNotify(amount);
        uint256 staked = totalStaked;
        if (staked == 0) {
            // Nobody is staked to receive these rewards — forward the whole amount straight to the
            // platform fee wallet instead of stockpiling it in the contract for whoever happens to
            // stake first (that would let the first staker claim the entire backlog as a windfall).
            // Mirrors V1's StakingPool.notifyReward.
            address wallet = IIgnitionXEscrow(escrow).feeWallet();
            _transferReward(wallet, amount);
            emit RewardSentToPlatform(wallet, amount);
            return;
        }
        uint256 scaled = amount * PRECISION + _remainder;
        uint256 inc = scaled / staked;
        _remainder = scaled - inc * staked;
        rewardPerShare += inc;
        emit RewardNotified(amount);
    }

    function earned(address account) public view returns (uint256) {
        return _stored[account] + Math.mulDiv(balanceOf[account], rewardPerShare - _paidPerShare[account], PRECISION);
    }

    function _claim(address to) private {
        _checkpoint(msg.sender);
        uint256 amount = _stored[msg.sender];
        if (amount == 0) return;
        _stored[msg.sender] = 0;
        _transferReward(to, amount);
        emit Claimed(msg.sender, to, amount);
    }

    function _checkpoint(address account) private {
        _stored[account] = earned(account);
        _paidPerShare[account] = rewardPerShare;
    }
}
