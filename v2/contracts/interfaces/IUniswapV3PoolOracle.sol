// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The views of a Uniswap V3 pool that LaunchFactoryV2 reads to price a pair against WETH.
///         Declared here rather than imported from v3-core, whose 0.7 sources this 0.8.26 project does
///         not build; the selectors and ABI encoding are those of `IUniswapV3PoolState`,
///         `IUniswapV3PoolImmutables` and `IUniswapV3PoolDerivedState`.
interface IUniswapV3PoolOracle {
    function token0() external view returns (address);
    function token1() external view returns (address);
    /// @notice The pool's fee tier, in hundredths of a bip; with the two tokens, its key in the factory.
    function fee() external view returns (uint24);
    /// @notice The liquidity in range at the pool's current tick.
    function liquidity() external view returns (uint128);
    /// @notice The cumulative tick (and seconds per liquidity) as of each `secondsAgos` before now.
    ///         Reverts with "OLD" when the pool's observations do not reach back that far.
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
}

/// @notice The one view of the Uniswap V3 factory LaunchFactoryV2 reads: the pool the factory deployed
///         for two tokens and a fee tier (either token order), or the zero address. Same selector and
///         encoding as `IUniswapV3Factory.getPool`.
interface IUniswapV3Factory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool);
}
