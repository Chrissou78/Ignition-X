// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test-only stand-in for a Uniswap V3 pool used as a price oracle: its tokens, its in-range
///         liquidity and the two tick cumulatives `observe` returns are set directly, so a test chooses
///         the exact mean tick (including negative, non-divisible cumulatives) without having to trade
///         a real V3 pool for thirty minutes.
/// @dev `observe` only answers the one window LaunchFactoryV2 is meant to ask for, [1800, 0]; any other
///      request reverts, so a factory that asked for a different window would fail its tests rather than
///      read the mock's numbers as if they covered it.
contract MockV3OraclePool {
    enum Failure {
        None,
        // What a real pool does when its observations do not reach back far enough.
        RevertOld,
        // Other shapes a revert can take, to prove the factory maps them all to the same error.
        RevertEmpty,
        RevertPanic,
        // Answers with the wrong number of cumulatives.
        ShortArrays
    }

    uint32 public constant WINDOW = 1800;

    address public token0;
    address public token1;
    /// @notice The fee tier the pool reports, which with its tokens is its key in a MockV3Factory.
    uint24 public fee = 3000;
    uint128 public liquidity;
    int56 public olderCumulative;
    int56 public newerCumulative;
    Failure public failure;

    constructor(address tokenA, address tokenB, uint128 liquidity_) {
        (token0, token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        liquidity = liquidity_;
    }

    /// @notice Sets the cumulatives so the 30-minute mean tick is exactly `tick`.
    function setMeanTick(int24 tick) external {
        olderCumulative = 0;
        newerCumulative = int56(tick) * int56(uint56(WINDOW));
    }

    function setCumulatives(int56 older, int56 newer) external {
        olderCumulative = older;
        newerCumulative = newer;
    }

    function setFee(uint24 fee_) external {
        fee = fee_;
    }

    function setLiquidity(uint128 liquidity_) external {
        liquidity = liquidity_;
    }

    function setFailure(Failure f) external {
        failure = f;
    }

    /// @notice Lets a test describe a pool whose tokens are not in sorted order (or not a pair at all).
    function setTokens(address token0_, address token1_) external {
        token0 = token0_;
        token1 = token1_;
    }

    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        require(secondsAgos.length == 2 && secondsAgos[0] == WINDOW && secondsAgos[1] == 0, "MOCK_WINDOW");
        Failure f = failure;
        if (f == Failure.RevertOld) revert("OLD");
        if (f == Failure.RevertEmpty) revert();
        if (f == Failure.RevertPanic) assert(false);
        uint256 n = f == Failure.ShortArrays ? 1 : 2;
        tickCumulatives = new int56[](n);
        secondsPerLiquidityCumulativeX128s = new uint160[](n);
        tickCumulatives[0] = olderCumulative;
        if (n == 2) tickCumulatives[1] = newerCumulative;
    }
}
