// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {RewardReceiverBase} from "./RewardReceiverBase.sol";
import {IStakingPoolV2} from "./interfaces/IHoodXEscrow.sol";

/// @title StakingPoolV2
/// @notice One per launch (an EIP-1167 clone). Holders stake the launched token and earn the launch's
///         Stakers share of fees in the pair token, pro rata to their stake at the moment each reward
///         arrives. Rewards are only ever pulled by the staker.
/// @dev Rewards arrive in lumps from FeeEscrowV2 (there is no streaming period), so each one is spread
///      over the stake in place when it lands: a reward-per-share accumulator scaled by 1e36, with the
///      division remainder carried into the next reward so nothing is lost to rounding in aggregate.
///      The escrow never notifies a reward while nothing is staked; it keeps it owed instead (see
///      FeeEscrowV2), so the zero-stake case never reaches this contract.
contract StakingPoolV2 is RewardReceiverBase, IStakingPoolV2 {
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

    error NoStakers();
    error ZeroAmount();
    error InsufficientStake();

    event Staked(address indexed account, uint256 amount);
    event Unstaked(address indexed account, uint256 amount);

    function initialize(address stakingToken_, Currency rewardCurrency_, address escrow_) external {
        if (stakingToken_ == address(0)) revert ZeroAddress();
        _initializeReceiver(rewardCurrency_, escrow_);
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
        _checkpoint(msg.sender);
        uint256 amount = _stored[msg.sender];
        if (amount == 0) return;
        _stored[msg.sender] = 0;
        _send(msg.sender, amount);
    }

    /// @notice Escrow only. Spreads `amount` over the current stake.
    function notifyReward(uint256 amount) external payable {
        _checkNotify(amount);
        uint256 staked = totalStaked;
        if (staked == 0) revert NoStakers();
        uint256 scaled = amount * PRECISION + _remainder;
        uint256 inc = scaled / staked;
        _remainder = scaled - inc * staked;
        rewardPerShare += inc;
        emit RewardNotified(amount);
    }

    function earned(address account) public view returns (uint256) {
        return _stored[account] + Math.mulDiv(balanceOf[account], rewardPerShare - _paidPerShare[account], PRECISION);
    }

    function _checkpoint(address account) private {
        _stored[account] = earned(account);
        _paidPerShare[account] = rewardPerShare;
    }
}
