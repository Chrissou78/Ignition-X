// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal interface for Uniswap V3's core Factory, redeclared under
///         0.8.x for the same reason as INonfungiblePositionManager above.
interface IUniswapV3Factory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool);
    function createPool(address tokenA, address tokenB, uint24 fee) external returns (address pool);
}
