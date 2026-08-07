// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {RevenueShareToken} from "./RevenueShareToken.sol";

/// @title RevenueShareTokenFactory
/// @notice Thin deployer, called once per campaign by MusicCampaignFactory.
///         Exists solely to keep RevenueShareToken's creation bytecode out
///         of MusicCampaignFactory itself — same reason StakingPoolFactory
///         exists for LaunchFactory (that contract embedding LaunchToken's
///         bytecode directly was fine at LaunchToken's size; RevenueShareToken
///         is heavier (AccessControl + Checkpoints + KYC logic) and pushed
///         MusicCampaignFactory over the 24576-byte EIP-170 deploy limit
///         when it embedded all three sub-contracts' creation code inline).
contract RevenueShareTokenFactory {
    event RevenueShareTokenDeployed(address indexed token);

    function deploy(string calldata name, string calldata symbol, address kycVerifier, address admin, address minter)
        external
        returns (address token)
    {
        token = address(new RevenueShareToken(name, symbol, kycVerifier, admin, minter));
        emit RevenueShareTokenDeployed(token);
    }
}
