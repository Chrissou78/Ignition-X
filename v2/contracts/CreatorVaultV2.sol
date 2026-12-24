// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {RewardReceiverBase} from "./RewardReceiverBase.sol";

/// @title CreatorVaultV2
/// @notice One per launch whose fees (base share or creator tax) go to the creator (an EIP-1167 clone).
///         The escrow pays into it in the pair token; only the creator can pull it out, and the
///         creator can hand the vault to another address (which is also how a creator contract that
///         cannot receive ETH redirects its payout). The vault pays the current creator whatever the
///         hook's config says, since the hook's `creator` field is fixed at launch.
contract CreatorVaultV2 is RewardReceiverBase {
    address public creator;
    /// @notice Rewards received and not yet claimed.
    uint256 public claimable;

    error NotCreator();

    event CreatorSet(address indexed creator);

    modifier onlyCreator() {
        if (msg.sender != creator) revert NotCreator();
        _;
    }

    constructor(address factory_, address escrow_) RewardReceiverBase(factory_, escrow_) {}

    /// @notice Factory only, once per clone, in the launch transaction.
    function initialize(address creator_, Currency rewardCurrency_) external {
        if (creator_ == address(0)) revert ZeroAddress();
        _initializeReceiver(rewardCurrency_);
        creator = creator_;
        emit CreatorSet(creator_);
    }

    /// @notice Escrow only.
    function notifyReward(uint256 amount) external payable nonReentrant {
        _checkNotify(amount);
        claimable += amount;
        emit RewardNotified(amount);
    }

    function claim() external nonReentrant onlyCreator {
        uint256 amount = claimable;
        if (amount == 0) return;
        claimable = 0;
        _transferReward(msg.sender, amount);
        emit Claimed(msg.sender, msg.sender, amount);
    }

    /// @notice Hand the vault (and everything unclaimed in it) to `newCreator`. One step: the creator
    ///         is choosing who gets their own money, and a zero address is refused.
    function setCreator(address newCreator) external onlyCreator {
        if (newCreator == address(0)) revert ZeroAddress();
        creator = newCreator;
        emit CreatorSet(newCreator);
    }
}
