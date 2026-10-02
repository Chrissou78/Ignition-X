// SPDX-License-Identifier: MIT
// This file is compiled with 0.8.24, not V2's 0.8.26, because it creates LaunchToken: LaunchToken.sol is
// V1's file copied verbatim with its exact `pragma solidity 0.8.24`, and a contract can only embed the
// creation code of a file compiled by the same compiler. It uses the same settings as V2 otherwise.
pragma solidity 0.8.24;

import {LaunchToken, LauncherTypes} from "./LaunchToken.sol";

/// @title TokenDeployerV2
/// @notice Deploys LaunchToken for LaunchFactoryV2, and only for it. It is its own contract because
///         LaunchToken's creation code (about 8 KB) would not fit in the factory alongside the V4 launch
///         logic (brief §8), and because LaunchToken must stay on V1's compiler.
/// @dev The factory is set once, by the account that deployed this contract, straight after the factory
///      is deployed: the factory takes this contract's address in its constructor, so this contract
///      cannot take the factory's in its own. Until then nothing can be deployed. Restricting the caller
///      means every token this contract creates is an Ignition X launch, and nobody can occupy an address the
///      factory will use.
contract TokenDeployerV2 {
    address public immutable deployer;
    address public factory;

    error NotDeployer();
    error NotFactory();
    error AlreadySet();
    error ZeroAddress();

    event FactorySet(address indexed factory);

    constructor() {
        deployer = msg.sender;
    }

    function setFactory(address factory_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0)) revert AlreadySet();
        if (factory_ == address(0)) revert ZeroAddress();
        factory = factory_;
        emit FactorySet(factory_);
    }

    /// @notice The whole supply goes to the factory, the only caller.
    function deployToken(
        string calldata name,
        string calldata symbol,
        LauncherTypes.TokenInfo calldata info,
        bytes32 salt
    ) external returns (address token) {
        if (msg.sender != factory) revert NotFactory();
        token = address(new LaunchToken{salt: salt}(name, symbol, msg.sender, info));
    }
}
