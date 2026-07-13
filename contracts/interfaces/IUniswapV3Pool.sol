// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal interface for a Uniswap V3 Pool — only what we need to
///         call initialize() right after pool creation.
interface IUniswapV3Pool {
    function initialize(uint160 sqrtPriceX96) external;
}
