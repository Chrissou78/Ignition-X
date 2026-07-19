// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal interface for a Uniswap V3 Pool — only what we need to
///         call initialize() right after pool creation.
interface IUniswapV3Pool {
    function initialize(uint160 sqrtPriceX96) external;

    function slot0()
        external
        view
        returns (
            uint160 sqrtPriceX96,
            int24 tick,
            uint16 observationIndex,
            uint16 observationCardinality,
            uint16 observationCardinalityNext,
            uint8 feeProtocol,
            bool unlocked
        );
}
