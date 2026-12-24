// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The V1 LaunchFactory's `stakingPoolOf`, set by the test.
contract MockV1LockFactory {
    mapping(address => address) public stakingPoolOf;

    function setPool(address token, address pool) external {
        stakingPoolOf[token] = pool;
    }
}
