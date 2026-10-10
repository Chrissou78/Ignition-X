// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Dest} from "../interfaces/IIgnitionXHook.sol";

interface IRewardReceiverLike {
    function notifyReward(uint256 amount) external payable;
}

/// @notice The escrow a real StakingPoolV2 clone talks to: `distributeStakers` (revertable on demand),
///         `pending` (settable, to make `stake` refuse with StakersPayoutPending) and `feeWallet`. `pay`
///         funds a pool the way the real escrow does (native as value, ERC-20 transferred first).
contract MockLockerEscrow {
    address public immutable feeWallet;
    bool public distributeReverts;
    uint256 public pendingStakers;

    constructor(address feeWallet_) {
        feeWallet = feeWallet_;
    }

    function setDistributeReverts(bool v) external {
        distributeReverts = v;
    }

    function setPendingStakers(uint256 v) external {
        pendingStakers = v;
    }

    function distributeStakers(PoolId) external view {
        require(!distributeReverts, "distribute");
    }

    function pending(PoolId, Dest d) external view returns (uint256) {
        return d == Dest.Stakers ? pendingStakers : 0;
    }

    function pay(address pool, address currency, uint256 amount) external payable {
        if (currency == address(0)) {
            IRewardReceiverLike(pool).notifyReward{value: amount}(amount);
        } else {
            IERC20(currency).transferFrom(msg.sender, pool, amount);
            IRewardReceiverLike(pool).notifyReward(amount);
        }
    }
}
