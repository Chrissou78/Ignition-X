// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test-only stand-in for a V1 LaunchFactory generation, as the V2 ticker reservation reads it:
///         `tickerTaken(keccak256(lower-cased ticker))` and `previousFactory()`.
contract MockV1Factory {
    mapping(bytes32 tickerHash => bool) public tickerTaken;
    address public previousFactory;

    function setTaken(bytes32 tickerHash, bool taken) external {
        tickerTaken[tickerHash] = taken;
    }

    function setPreviousFactory(address previous) external {
        previousFactory = previous;
    }
}

/// @notice A V1 generation from before `previousFactory` existed: the walk must stop here, not revert.
contract MockV1FactoryLegacy {
    mapping(bytes32 tickerHash => bool) public tickerTaken;

    function setTaken(bytes32 tickerHash, bool taken) external {
        tickerTaken[tickerHash] = taken;
    }
}

/// @notice A V1 lookup that exists and reverts with data: V2 must not read it as "not taken".
contract MockV1FactoryReverting {
    error Broken();

    function tickerTaken(bytes32) external pure returns (bool) {
        revert Broken();
    }
}

/// @notice A V1 lookup that burns all the gas it is given: an empty revert that is really an out-of-gas,
///         which V2 must refuse to read as "not taken" (V1LookupOutOfGas).
contract MockV1FactoryGasBurner {
    function tickerTaken(bytes32) external pure returns (bool) {
        while (true) {}
        return false;
    }
}
