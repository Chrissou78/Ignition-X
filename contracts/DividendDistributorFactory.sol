// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {DividendDistributor} from "./DividendDistributor.sol";

/// @title DividendDistributorFactory
/// @notice Thin deployer, called once per campaign by MusicCampaignFactory —
///         same bytecode-size reasoning as RevenueShareTokenFactory.sol.
contract DividendDistributorFactory {
    event DividendDistributorDeployed(address indexed distributor);

    function deploy(address token, address admin, address feeRecipient) external returns (address distributor) {
        distributor = address(new DividendDistributor(token, admin, feeRecipient));
        emit DividendDistributorDeployed(distributor);
    }
}
