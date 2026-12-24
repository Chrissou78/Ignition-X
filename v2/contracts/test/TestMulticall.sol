// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test-only account that makes several calls as itself in one transaction, so a test can run
///         an attack that only works atomically (buy, stake, distribute, claim, unstake) exactly as a bot
///         contract would. Receives ETH, so it can be paid native rewards.
contract TestMulticall {
    receive() external payable {}

    /// @notice Each call in order, with its own value, as this contract; the first failure reverts the
    ///         whole batch with its reason unchanged.
    function run(address[] calldata targets, bytes[] calldata data, uint256[] calldata values) external payable {
        for (uint256 i = 0; i < targets.length; i++) {
            (bool ok, bytes memory ret) = targets[i].call{value: values[i]}(data[i]);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
    }
}
