// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {HoodXFeeMath} from "../libraries/HoodXFeeMath.sol";

/// @dev Test-only wrapper: the library's functions are `internal`, so tests reach them through
///      this contract. It is never deployed outside the test suite.
contract FeeMathHarness {
    function totalBps(uint16 creatorTaxBps) external pure returns (uint256) {
        return HoodXFeeMath.totalBps(creatorTaxBps);
    }

    function feeOnGross(uint256 gross, uint256 bps) external pure returns (uint256) {
        return HoodXFeeMath.feeOnGross(gross, bps);
    }

    function feeOnNet(uint256 net, uint256 bps) external pure returns (uint256) {
        return HoodXFeeMath.feeOnNet(net, bps);
    }

    function split(uint256 fee, uint16 creatorTaxBps)
        external
        pure
        returns (uint256 platform, uint256 baseDest, uint256 tax)
    {
        return HoodXFeeMath.split(fee, creatorTaxBps);
    }

    function snipeBps(uint256 launchTs, uint256 nowTs) external pure returns (uint256) {
        return HoodXFeeMath.snipeBps(launchTs, nowTs);
    }
}
