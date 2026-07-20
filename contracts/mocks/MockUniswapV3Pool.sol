// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

contract MockUniswapV3Pool {
    int24 public tick;
    uint160 public sqrtPriceX96;
    uint16 public observationCardinalityNext;
    bool public initialized;

    constructor(int24 initialTick) {
        tick = initialTick;
    }

    // Lets tests move the price mid-run (bonus conversion quoting, lock
    // expiry scenarios) without redeploying the pool. Real Uniswap V3
    // pools obviously don't expose this — test-only escape hatch.
    function setTick(int24 newTick) external {
        tick = newTick;
    }

    function initialize(uint160 _sqrtPriceX96) external {
        require(!initialized, "already initialized");
        sqrtPriceX96 = _sqrtPriceX96;
        initialized = true;
    }

    function increaseObservationCardinalityNext(uint16 newCardinality) external {
        if (newCardinality > observationCardinalityNext) observationCardinalityNext = newCardinality;
    }

    function slot0()
        external
        view
        returns (uint160, int24, uint16, uint16, uint16, uint8, bool)
    {
        return (sqrtPriceX96, tick, 0, 1, observationCardinalityNext, 0, true);
    }

    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        tickCumulatives = new int56[](secondsAgos.length);
        secondsPerLiquidityCumulativeX128s = new uint160[](secondsAgos.length);
        for (uint256 i = 0; i < secondsAgos.length; i++) {
            tickCumulatives[i] = int56(tick) * int56(uint56(secondsAgos[i]));
        }
    }
}
