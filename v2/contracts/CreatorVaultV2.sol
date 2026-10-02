// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {RewardReceiverBase} from "./RewardReceiverBase.sol";
import {IRewardReceiver} from "./interfaces/IHoodXEscrow.sol";

/// @title CreatorVaultV2
/// @notice One per launch whose fees (base share or creator tax) go to the creator (an EIP-1167 clone).
///         The escrow pays into it in the pair token; only the creator can pull it out, and the
///         creator can hand the vault to another address. The vault keeps paying the current creator
///         whatever the hook's config says, since the hook's `creator` field is fixed at launch.
contract CreatorVaultV2 is RewardReceiverBase, IRewardReceiver {
    address public creator;
    /// @notice Rewards received and not yet claimed.
    uint256 public claimable;

    error NotCreator();

    event CreatorSet(address indexed creator);

    modifier onlyCreator() {
        if (msg.sender != creator) revert NotCreator();
        _;
    }

    function initialize(address creator_, Currency rewardCurrency_, address escrow_) external {
        if (creator_ == address(0)) revert ZeroAddress();
        _initializeReceiver(rewardCurrency_, escrow_);
        creator = creator_;
        emit CreatorSet(creator_);
    }

    /// @notice Escrow only.
    function notifyReward(uint256 amount) external payable {
        _checkNotify(amount);
        claimable += amount;
        emit RewardNotified(amount);
    }

    function claim() external nonReentrant onlyCreator {
        uint256 amount = claimable;
        if (amount == 0) return;
        claimable = 0;
        _send(msg.sender, amount);
    }

    /// @notice Hand the vault (and everything unclaimed in it) to `newCreator`. One step: the creator
    ///         is choosing who gets their own money, and a zero address is refused.
    function setCreator(address newCreator) external onlyCreator {
        if (newCreator == address(0)) revert ZeroAddress();
        creator = newCreator;
        emit CreatorSet(newCreator);
    }
}
