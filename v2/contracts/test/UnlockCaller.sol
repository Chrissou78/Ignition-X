// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";

/// @notice Test-only account that makes calls from inside a PoolManager unlock of its own, the way a
///         router or a hook callback would, to show what the escrow and the staking pools do when the
///         PoolManager is already unlocked. Holds tokens and ETH like any wallet.
contract UnlockCaller is IUnlockCallback {
    IPoolManager public immutable manager;

    error NotManager();

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    receive() external payable {}

    /// @notice Call `target` with `data` as this contract, outside any unlock, bubbling up any revert.
    function exec(address target, bytes calldata data) external {
        _call(target, data);
    }

    /// @notice Open an unlock and, inside it, call `target` with `data` as this contract, bubbling up any
    ///         revert unchanged (the PoolManager does not wrap reverts from an unlock callback).
    function execInUnlock(address target, bytes calldata data) external {
        manager.unlock(abi.encode(target, data));
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert NotManager();
        (address target, bytes memory data) = abi.decode(raw, (address, bytes));
        _call(target, data);
        return "";
    }

    function _call(address target, bytes memory data) private {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}
