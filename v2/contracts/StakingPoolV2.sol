// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {RewardReceiverBase} from "./RewardReceiverBase.sol";
import {IIgnitionXEscrow, IStakingPoolV2} from "./interfaces/IIgnitionXEscrow.sol";
import {Dest} from "./interfaces/IIgnitionXHook.sol";

/// @title StakingPoolV2
/// @notice One per launch (an EIP-1167 clone). Holders stake the launched token and earn the launch's
///         Stakers share of fees in the pair token, pro rata to their stake at the moment each reward
///         arrives. Rewards are only ever pulled by the staker.
/// @dev As in V1's StakingPool, every stake, unstake and claim first harvests: it has the escrow book
///      the launch's accrued fees and pay the stakers' share into this pool (`distributeStakers`), so
///      fees are always shared by the stake that was in place while they accrued. While nothing is
///      staked that share goes on to the platform fee wallet (`notifyReward`), again as in V1. Without
///      the harvest, a newcomer could stake, have the backlog paid in and claim a share of fees that
///      accrued before they joined (all of it, in a pool with no stake), and an unstaker would lose
///      their share of fees that accrued while they were staked.
///
///      The harvest runs outside this pool's reentrancy guard, because the escrow's payout calls back
///      into `notifyReward`, which is guarded; each state-changing section after it is guarded and uses
///      nothing it read before the harvest. Inside another PoolManager unlock the escrow cannot pay
///      (unlocks do not nest) and defers the payout, so `stake` checks afterwards that nothing is left
///      owed to the stakers and reverts otherwise: that closes the way round the harvest. `unstake` and
///      `claim` harvest on a best-effort basis and never revert because of it, so a staker can always
///      leave and always collect what they have earned; one who does either from inside another unlock
///      simply forgoes their share of what was still unpaid.
///
///      Within those rules rewards are credited instantly, with no streaming period, as in V1: a stake
///      shares in fees that accrue after it is placed, however briefly it stays. Each reward is spread
///      over the stake in place when it lands with a reward-per-share accumulator scaled by 1e36; the
///      division remainder is carried into the next reward, so the pool as a whole loses nothing to
///      rounding. Each account's `earned` is floored, so per-account dust (at most one unit per account
///      per checkpoint) stays in the pool.
contract StakingPoolV2 is IStakingPoolV2, RewardReceiverBase {
    using SafeERC20 for IERC20;

    uint256 private constant PRECISION = 1e36;

    IERC20 public stakingToken;
    /// @notice The launch's pool, by which the escrow knows the launch.
    PoolId public poolId;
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
    error StakersPayoutPending();

    event Staked(address indexed account, uint256 amount);
    event Unstaked(address indexed account, uint256 amount);
    event RewardSentToPlatform(address indexed feeWallet, uint256 amount);

    constructor(address factory_, address escrow_) RewardReceiverBase(factory_, escrow_) {}

    /// @notice Factory only, once per clone, in the launch transaction. `poolId_` is the launch's pool,
    ///         which the harvest names to the escrow.
    function initialize(address stakingToken_, Currency rewardCurrency_, PoolId poolId_) external {
        if (stakingToken_ == address(0)) revert ZeroAddress();
        _initializeReceiver(rewardCurrency_);
        stakingToken = IERC20(stakingToken_);
        poolId = poolId_;
    }

    /// @notice Stake `amount` of the launched token. Fees accrued before this call are paid out first,
    ///         to the stake already in place (or to the platform if there is none), so none of them
    ///         reach the new stake.
    /// @dev Reverts with StakersPayoutPending if that payout could not be made: when this is called from
    ///      inside another PoolManager unlock, or while the stakers' payout itself is failing (an issuer
    ///      freeze on this pool or, with nothing staked, on the fee wallet). Staking has to wait then,
    ///      because staking anyway would let the new stake share fees it was not there for. The harvest
    ///      is called without try/catch for the same reason: if it reverts, so does the stake.
    function stake(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        IIgnitionXEscrow e = IIgnitionXEscrow(escrow);
        PoolId id = poolId;
        e.distributeStakers(id);
        if (e.pending(id, Dest.Stakers) != 0) revert StakersPayoutPending();
        _stake(amount);
    }

    /// @notice Unstake `amount`. Fees accrued while it was staked are paid in first, so the unstaker
    ///         keeps their share of them; unstaking never forfeits rewards.
    /// @dev The harvest is best-effort and never makes this revert (see the contract notes).
    function unstake(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        _tryHarvest();
        _unstake(amount);
    }

    /// @notice Pay out everything the caller has earned, the latest fees included.
    function claim() external {
        _tryHarvest();
        _claim(msg.sender);
    }

    /// @notice Same, paid to `to`: lets a contract staker that cannot receive the reward currency
    ///         (for example one that rejects ETH) send it somewhere that can.
    function claim(address to) external {
        if (to == address(0)) revert ZeroAddress();
        _tryHarvest();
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

    /// @dev The harvest for `unstake` and `claim`. Whatever goes wrong in it (another unlock in progress,
    ///      the escrow already busy, too little gas) is swallowed, so leaving and collecting never depend
    ///      on it. A wallet's gas estimate cannot quietly skip it either: a harvest that runs out of gas
    ///      reverts with `PayoutOutOfGas` and hands back at most about an eighth of the gas it was given
    ///      (the escrow's out-of-gas check), which is less than the rest of the call (a token transfer
    ///      and a few storage writes) needs, so the whole call fails rather than completing without it.
    function _tryHarvest() private {
        try IIgnitionXEscrow(escrow).distributeStakers(poolId) {} catch {}
    }

    function _stake(uint256 amount) private nonReentrant {
        _checkpoint(msg.sender);
        balanceOf[msg.sender] += amount;
        totalStaked += amount;
        stakingToken.safeTransferFrom(msg.sender, address(this), amount);
        emit Staked(msg.sender, amount);
    }

    function _unstake(uint256 amount) private nonReentrant {
        uint256 bal = balanceOf[msg.sender];
        if (amount > bal) revert InsufficientStake();
        _checkpoint(msg.sender);
        balanceOf[msg.sender] = bal - amount;
        totalStaked -= amount;
        stakingToken.safeTransfer(msg.sender, amount);
        emit Unstaked(msg.sender, amount);
    }

    function _claim(address to) private nonReentrant {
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
