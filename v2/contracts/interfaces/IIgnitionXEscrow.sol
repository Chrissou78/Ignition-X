// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

/// @notice What the hook and the per-launch reward contracts need from FeeEscrowV2. The hook calls
///         `flushForCto` from `cto`, before it flips a launch's destinations, so that what has
///         accrued so far is booked to the destinations in force when it accrued (the hook's ledgers
///         do not record a destination, so the order is what makes this correct). Staking pools read
///         `feeWallet` to forward a reward that arrives while nothing is staked.
interface IIgnitionXEscrow {
    function flushForCto(PoolKey calldata key) external;
    function feeWallet() external view returns (address);
}

/// @notice A per-launch contract the escrow pays rewards into (a staking pool or a creator vault).
///         For an ERC-20 reward the tokens have already been transferred when this is called; for
///         native ETH they arrive as the call's value. `escrow` lets the factory assert the wiring.
interface IRewardReceiver {
    function notifyReward(uint256 amount) external payable;
    function escrow() external view returns (address);
}

interface IStakingPoolV2 is IRewardReceiver {
    function totalStaked() external view returns (uint256);
}
