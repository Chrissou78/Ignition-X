// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

/// @notice Test-only stand-in for the factory's clone step. The reward implementations are deployed
///         with this contract as their `factory`, so it can do what the real factory will: clone and
///         initialise in one call. It reports each clone's address in an event.
contract TestCloner {
    event Cloned(address clone);

    /// @notice Clone `implementation` and, if `initData` is non-empty, call it on the clone as this
    ///         contract (the factory), bubbling up any revert.
    function clone(address implementation, bytes calldata initData) external returns (address c) {
        c = Clones.clone(implementation);
        if (initData.length > 0) _call(c, initData);
        emit Cloned(c);
    }

    /// @notice Call `target` as this contract (the factory), bubbling up any revert unchanged.
    function exec(address target, bytes calldata data) external {
        _call(target, data);
    }

    function _call(address target, bytes calldata data) private {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}
