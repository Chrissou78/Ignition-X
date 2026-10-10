// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice The V1 StakingPool's shape: stake/unstake settle into pending, claim pays WETH and the staking
///         token and reverts NothingToClaim when there is nothing. `notifyReward` (test only) spreads
///         rewards over the stake; `setBroken` makes claim revert.
contract MockV1StakingPool {
    using SafeERC20 for IERC20;

    IERC20 public immutable stakingToken;
    IERC20 public immutable weth;
    uint256 public totalStaked;
    uint256 private _wethPerShare;
    uint256 private _tokenPerShare;
    bool public broken;
    mapping(address => uint256) public staked;
    mapping(address => uint256) private _wethPaid;
    mapping(address => uint256) private _tokenPaid;
    mapping(address => uint256) private _pendingWeth;
    mapping(address => uint256) private _pendingToken;

    error NothingToClaim();
    error Broken();

    constructor(IERC20 stakingToken_, IERC20 weth_) {
        stakingToken = stakingToken_;
        weth = weth_;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function notifyReward(uint256 wethAmt, uint256 tokenAmt) external {
        if (wethAmt > 0) weth.safeTransferFrom(msg.sender, address(this), wethAmt);
        if (tokenAmt > 0) stakingToken.safeTransferFrom(msg.sender, address(this), tokenAmt);
        _wethPerShare += (wethAmt * 1e36) / totalStaked;
        _tokenPerShare += (tokenAmt * 1e36) / totalStaked;
    }

    function pendingRewards(address a) public view returns (uint256 w, uint256 t) {
        w = _pendingWeth[a] + (staked[a] * (_wethPerShare - _wethPaid[a])) / 1e36;
        t = _pendingToken[a] + (staked[a] * (_tokenPerShare - _tokenPaid[a])) / 1e36;
    }

    function stake(uint256 amount) external {
        _settle(msg.sender);
        stakingToken.safeTransferFrom(msg.sender, address(this), amount);
        staked[msg.sender] += amount;
        totalStaked += amount;
    }

    function unstake(uint256 amount) external {
        _settle(msg.sender);
        staked[msg.sender] -= amount;
        totalStaked -= amount;
        stakingToken.safeTransfer(msg.sender, amount);
    }

    function claim() external {
        if (broken) revert Broken();
        _settle(msg.sender);
        uint256 w = _pendingWeth[msg.sender];
        uint256 t = _pendingToken[msg.sender];
        if (w == 0 && t == 0) revert NothingToClaim();
        _pendingWeth[msg.sender] = 0;
        _pendingToken[msg.sender] = 0;
        if (w > 0) weth.safeTransfer(msg.sender, w);
        if (t > 0) stakingToken.safeTransfer(msg.sender, t);
    }

    function _settle(address a) private {
        (uint256 w, uint256 t) = pendingRewards(a);
        _pendingWeth[a] = w;
        _pendingToken[a] = t;
        _wethPaid[a] = _wethPerShare;
        _tokenPaid[a] = _tokenPerShare;
    }
}
