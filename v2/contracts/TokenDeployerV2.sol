// SPDX-License-Identifier: MIT
// This file is compiled with 0.8.24, not V2's 0.8.26, because it creates LaunchToken: LaunchToken.sol is
// V1's file copied verbatim with its exact `pragma solidity 0.8.24`, and a contract can only embed the
// creation code of a file compiled by the same compiler. It uses the same settings as V2 otherwise.
pragma solidity 0.8.24;

import {LaunchToken, LauncherTypes} from "./LaunchToken.sol";

/// @title TokenDeployerV2
/// @notice Deploys LaunchToken for LaunchFactoryV2. It is its own contract because LaunchToken's
///         creation code (about 8 KB) would not fit in the factory alongside the V4 launch logic
///         (brief §8), and because LaunchToken must stay on V1's compiler.
/// @dev Anyone may call it, which is harmless: the whole supply always goes to the caller, and the
///      CREATE2 salt is scoped by the caller, so nobody can deploy a token at an address the factory will
///      use and make its launch revert.
contract TokenDeployerV2 {
    event TokenDeployed(address indexed caller, address token);

    function deployToken(
        string calldata name,
        string calldata symbol,
        LauncherTypes.TokenInfo calldata info,
        bytes32 salt
    ) external returns (address token) {
        token = address(
            new LaunchToken{salt: keccak256(abi.encode(msg.sender, salt))}(name, symbol, msg.sender, info)
        );
        emit TokenDeployed(msg.sender, token);
    }
}
