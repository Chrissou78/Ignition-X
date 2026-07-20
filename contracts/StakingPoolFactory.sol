// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {StakingPool} from "./StakingPool.sol";

/// @title StakingPoolFactory
/// @notice Thin deployer, called once per launch by LaunchFactory. Exists solely
///         to keep StakingPool's creation bytecode out of LaunchFactory itself.
contract StakingPoolFactory {
    event StakingPoolCreated(address indexed stakingPool, address indexed token);

    function deploy(
        address stakingToken,
        address weth,
        address pool,
        address treasury,
        address owner_
    ) external returns (address stakingPool) {
        stakingPool = address(new StakingPool(stakingToken, weth, pool, treasury, owner_));
        emit StakingPoolCreated(stakingPool, stakingToken);
    }
}
