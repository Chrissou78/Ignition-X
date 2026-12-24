// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test-only stand-in for the Uniswap V3 factory's pool registry. A test registers each
///         MockV3OraclePool it wants LaunchFactoryV2 to accept as the pool for its two tokens and fee
///         tier; like the real factory, `getPool` answers for either token order and returns the zero
///         address for anything not registered, which is how a look-alike pool is told apart.
contract MockV3Factory {
    mapping(address tokenA => mapping(address tokenB => mapping(uint24 fee => address pool))) public getPool;

    function setPool(address tokenA, address tokenB, uint24 fee, address pool) external {
        getPool[tokenA][tokenB][fee] = pool;
        getPool[tokenB][tokenA][fee] = pool;
    }
}
