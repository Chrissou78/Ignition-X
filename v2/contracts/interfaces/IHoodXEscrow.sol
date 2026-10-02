// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

/// @notice The one escrow function the hook calls: from `cto`, before it flips a launch's
///         destinations, so that what has accrued so far is booked to the destinations in force when
///         it accrued. The hook's ledgers do not record a destination, so the order is what makes this
///         correct.
interface IHoodXEscrow {
    function flushForCto(PoolKey calldata key) external;
}

/// @notice A per-launch contract the escrow pays rewards into (a staking pool or a creator vault).
///         For an ERC-20 reward the tokens have already been transferred when this is called; for
///         native ETH they arrive as the call's value.
interface IRewardReceiver {
    function notifyReward(uint256 amount) external payable;
}

interface IStakingPoolV2 is IRewardReceiver {
    function totalStaked() external view returns (uint256);
}
