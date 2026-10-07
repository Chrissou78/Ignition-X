// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IPendingView {
    function pending(bytes32 id, uint8 dest) external view returns (uint256);
}

/// @notice Test-only probe for gas griefing: makes one call with an exact gas allowance, reads what the
///         escrow still has pending for one destination afterwards, and reverts with both, so that every
///         attempt can be made with eth_call and leaves no state behind.
contract GasProbe {
    error Outcome(bool ok, uint256 pendingAfter);

    function attempt(address target, bytes calldata data, uint256 gas, address escrow, bytes32 id, uint8 dest)
        external
    {
        (bool ok,) = target.call{gas: gas}(data);
        revert Outcome(ok, IPendingView(escrow).pending(id, dest));
    }
}
