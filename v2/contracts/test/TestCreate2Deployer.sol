// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Test-only stand-in for the canonical Arachnid CREATE2 deployer. The hook's permissions
///         live in the low 14 bits of its address, so tests must deploy it at a mined CREATE2
///         address exactly as production will, rather than etching code into a chosen address.
contract TestCreate2Deployer {
    event Deployed(address addr, bytes32 salt);

    error DeployFailed();

    function deploy(bytes32 salt, bytes calldata initCode) external returns (address addr) {
        bytes memory code = initCode;
        assembly ("memory-safe") {
            addr := create2(0, add(code, 0x20), mload(code), salt)
        }
        if (addr == address(0)) revert DeployFailed();
        emit Deployed(addr, salt);
    }
}
