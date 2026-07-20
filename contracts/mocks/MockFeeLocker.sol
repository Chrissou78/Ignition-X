// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IStakingPoolReward {
    function notifyReward(uint256 wethAmount, uint256 tokenAmount) external;
}

/// @notice Test-only stand-in for FeeLocker, used solely to exercise the
/// StakingPool auto-harvest callback path under realistic external-call shape.
contract MockFeeLocker {
    address public stakingPool;
    uint256 public pendingWeth;
    uint256 public pendingToken;

    function setStakingPool(address _pool) external {
        stakingPool = _pool;
    }

    function queueReward(uint256 wethAmount, uint256 tokenAmount) external {
        pendingWeth += wethAmount;
        pendingToken += tokenAmount;
    }

    // Mirrors FeeLocker.collectAndDistribute's shape: called permissionlessly,
    // approves then notifies. No-ops if nothing queued.
    function collectAndDistribute(uint256 /* positionId */) external {
        uint256 w = pendingWeth;
        uint256 t = pendingToken;
        if (w == 0 && t == 0) return;
        pendingWeth = 0;
        pendingToken = 0;

        if (w > 0) IERC20(_weth()).approve(stakingPool, w);
        if (t > 0) IERC20(_token()).approve(stakingPool, t);
        IStakingPoolReward(stakingPool).notifyReward(w, t);
    }

    // Test convenience: read the tokens off the pool itself so this mock
    // doesn't need its own constructor wiring.
    function _weth() internal view returns (address) {
        (bool ok, bytes memory data) = stakingPool.staticcall(abi.encodeWithSignature("weth()"));
        require(ok, "weth() failed");
        return abi.decode(data, (address));
    }

    function _token() internal view returns (address) {
        (bool ok, bytes memory data) = stakingPool.staticcall(abi.encodeWithSignature("stakingToken()"));
        require(ok, "stakingToken() failed");
        return abi.decode(data, (address));
    }
}
