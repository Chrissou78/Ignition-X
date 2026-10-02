// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title RewardReceiverBase
/// @notice What StakingPoolV2 and CreatorVaultV2 share: both are EIP-1167 clones that the escrow pays a
///         launch's rewards into, in the launch's pair token (which may be native ETH), and both pay
///         them out only when their owner pulls.
/// @dev Clones have no constructor, so setup happens in an initializer that runs once; the factory
///      clones and initialises in the same transaction, so nobody can initialise a clone first. The
///      implementation itself is locked in its constructor. Reentrancy uses transient storage, which
///      needs no initialisation in a clone.
abstract contract RewardReceiverBase is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @notice The only account allowed to notify rewards.
    address public escrow;
    /// @notice The launch's pair token; address(0) is native ETH.
    Currency public rewardCurrency;
    bool private _initialized;

    error AlreadyInitialized();
    error ZeroAddress();
    error NotEscrow();
    error BadValue();
    error TransferFailed();

    event RewardNotified(uint256 amount);
    event Claimed(address indexed to, uint256 amount);

    constructor() {
        // The implementation is never used directly; locking it stops anyone from initialising it.
        _initialized = true;
    }

    function _initializeReceiver(Currency rewardCurrency_, address escrow_) internal {
        if (_initialized) revert AlreadyInitialized();
        if (escrow_ == address(0)) revert ZeroAddress();
        _initialized = true;
        rewardCurrency = rewardCurrency_;
        escrow = escrow_;
    }

    /// @dev The escrow sends native rewards as the call's value and ERC-20 rewards beforehand, so the
    ///      value must match exactly: anything else would let the books and the balance disagree.
    function _checkNotify(uint256 amount) internal view {
        if (msg.sender != escrow) revert NotEscrow();
        if (msg.value != (rewardCurrency.isAddressZero() ? amount : 0)) revert BadValue();
    }

    /// @dev Pull payout to the account claiming. Native ETH goes by call with all gas, so a contract
    ///      wallet can receive it; callers update their books first and are nonReentrant.
    function _send(address to, uint256 amount) internal {
        if (rewardCurrency.isAddressZero()) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(Currency.unwrap(rewardCurrency)).safeTransfer(to, amount);
        }
        emit Claimed(to, amount);
    }
}
