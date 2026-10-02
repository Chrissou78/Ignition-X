// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

/// @notice Test-only stand-in for the factory's clone step: makes an EIP-1167 clone of an
///         implementation and reports its address in an event, so tests can initialise it the way the
///         factory will inside its launch transaction.
contract TestCloner {
    event Cloned(address clone);

    function clone(address implementation) external returns (address c) {
        c = Clones.clone(implementation);
        emit Cloned(c);
    }
}
