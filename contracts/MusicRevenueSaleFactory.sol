// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {MusicRevenueSale} from "./MusicRevenueSale.sol";

/// @title MusicRevenueSaleFactory
/// @notice Thin deployer, called once per campaign by MusicCampaignFactory —
///         same bytecode-size reasoning as RevenueShareTokenFactory.sol.
contract MusicRevenueSaleFactory {
    event MusicRevenueSaleDeployed(address indexed sale);

    function deploy(
        address kycVerifier,
        address usdg,
        address token,
        address artist,
        uint256 totalSupplyForSale,
        uint256 fundingGoal,
        uint256 deadline,
        uint16 platformFeeBps,
        address platformFeeRecipient,
        address admin
    ) external returns (address sale) {
        sale = address(
            new MusicRevenueSale(
                kycVerifier, usdg, token, artist, totalSupplyForSale, fundingGoal, deadline, platformFeeBps, platformFeeRecipient, admin
            )
        );
        emit MusicRevenueSaleDeployed(sale);
    }
}
