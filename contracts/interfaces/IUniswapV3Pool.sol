// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal interface for a Uniswap V3 Pool — covers pool
///         initialization, TWAP observation (via OracleLibrary), and growing
///         the observation buffer so historical queries don't revert on
///         freshly created pools.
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

    /// @notice Returns cumulative tick and seconds-per-liquidity values at each
    ///         requested time offset (in seconds before now). Reverts with
    ///         "OLD" if the requested offset predates the pool's stored
    ///         observation history.
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (
            int56[] memory tickCumulatives,
            uint160[] memory secondsPerLiquidityCumulativeX128s
        );

    /// @notice Grows the pool's observation buffer so it can retain more
    ///         historical data. Must be called (and given time to fill) before
    ///         TWAP queries beyond the pool's current cardinality will succeed.
    function increaseObservationCardinalityNext(uint16 observationCardinalityNext) external;
}
