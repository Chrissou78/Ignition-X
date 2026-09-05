// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {StakingPool} from "./StakingPool.sol";
import {CreatorFeeVault} from "./CreatorFeeVault.sol";

/// @title StakingPoolFactory
/// @notice Thin deployer, called once per launch by LaunchFactory. Exists solely
///         to keep the reward target's creation bytecode out of LaunchFactory
///         itself.
///
/// Deploys ONE OF TWO reward targets, chosen by the creator at launch. Both
/// satisfy the same `notifyReward(uint256,uint256)` interface FeeLocker calls,
/// which is what makes the choice possible without FeeLocker knowing about it.
contract StakingPoolFactory {
    event StakingPoolCreated(address indexed stakingPool, address indexed token);
    event CreatorFeeVaultCreated(address indexed vault, address indexed token, address indexed creator);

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

    /// The creator-fee alternative: LP fees accrue to the creator, who claims
    /// them manually and pays the platform's cut on claim. See CreatorFeeVault.
    function deployCreatorVault(
        address projectToken,
        address weth,
        address pool,
        address creator,
        address platformRecipient,
        address owner_
    ) external returns (address vault) {
        vault = address(new CreatorFeeVault(projectToken, weth, pool, creator, platformRecipient, owner_));
        emit CreatorFeeVaultCreated(vault, projectToken, creator);
    }
}
