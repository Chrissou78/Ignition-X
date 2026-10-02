// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test-only hostile ETH recipient. Used as a fee wallet or as a staker, it tries one call back
///         into the contract that is paying it (from inside `receive`) and records what happened. With
///         `bubble` set it re-raises the failure, which makes the payment itself fail.
contract ReentrantReceiver {
    address public target;
    bytes public payload;
    bool public bubble;

    uint256 public received;
    uint256 public attempts;
    bool public reentered;
    bytes public lastError;

    function arm(address target_, bytes calldata payload_, bool bubble_) external {
        target = target_;
        payload = payload_;
        bubble = bubble_;
    }

    /// @notice Call `to` as this contract, bubbling up any revert unchanged.
    function exec(address to, bytes calldata data) external payable returns (bytes memory ret) {
        bool ok;
        (ok, ret) = to.call{value: msg.value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    /// @notice When set, every ETH payment to this contract reverts (a contract staker that cannot
    ///         receive ETH).
    bool public rejectEth;

    function setRejectEth(bool reject) external {
        rejectEth = reject;
    }

    receive() external payable {
        if (rejectEth) revert("no ETH");
        received += msg.value;
        if (target == address(0) || attempts > 0) return;
        attempts++;
        (bool ok, bytes memory ret) = target.call(payload);
        if (ok) {
            reentered = true;
        } else {
            lastError = ret;
            if (bubble) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
    }
}
