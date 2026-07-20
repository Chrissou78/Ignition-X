// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {MockUniswapV3Pool} from "./MockUniswapV3Pool.sol";

contract MockUniswapV3Factory {
    mapping(bytes32 => address) public pools;

    event PoolCreated(address token0, address token1, uint24 fee, address pool);

    function _key(address tokenA, address tokenB, uint24 fee) internal pure returns (bytes32) {
        (address t0, address t1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        return keccak256(abi.encodePacked(t0, t1, fee));
    }

    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool) {
        return pools[_key(tokenA, tokenB, fee)];
    }

    function createPool(address tokenA, address tokenB, uint24 fee) external returns (address pool) {
        bytes32 key = _key(tokenA, tokenB, fee);
        require(pools[key] == address(0), "pool exists");
        pool = address(new MockUniswapV3Pool(0)); // arbitrary initial tick; LaunchFactory immediately calls initialize() with the real price
        pools[key] = pool;
        emit PoolCreated(tokenA < tokenB ? tokenA : tokenB, tokenA < tokenB ? tokenB : tokenA, fee, pool);
    }
}
