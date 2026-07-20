// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";

interface IPositionManagerV3 {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }
    function mint(MintParams calldata params)
        external payable
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
    function refundETH() external payable;
}

contract LiquidityFeeRouter is ReentrancyGuard, Ownable2Step {
    using SafeERC20 for IERC20;

    IPositionManagerV3 public immutable positionManager;
    address public immutable weth;
    address public feeRecipient;
    uint256 public liquidityFeeBps = 30;
    uint256 public constant MAX_FEE_BPS = 300;

    // token => amount accrued and not yet sent to feeRecipient.
    // address(0) is used as the key for native ETH.
    mapping(address => uint256) public accruedFees;

    event LiquidityMinted(
        address indexed user,
        uint256 tokenId,
        uint256 amount0,
        uint256 amount1,
        uint256 fee0,
        uint256 fee1,
        uint256 refund0,
        uint256 refund1
    );
    event FeeParamsUpdated(uint256 newBps, address newRecipient);
    event FeesAccrued(address indexed token, uint256 amount);
    event FeesClaimed(address indexed token, uint256 amount, address indexed caller);

    error ZeroAddress();

    constructor(address _positionManager, address _weth, address _feeRecipient, address _owner) Ownable(_owner) {
        if (_positionManager == address(0) || _weth == address(0) || _feeRecipient == address(0)) revert ZeroAddress();
        positionManager = IPositionManagerV3(_positionManager);
        weth = _weth;
        feeRecipient = _feeRecipient;
    }

    function mintWithFee(IPositionManagerV3.MintParams calldata params, bool isEthSide0)
        external
        payable
        nonReentrant
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        uint256 balanceBefore = address(this).balance - msg.value;

        uint256 fee0 = (params.amount0Desired * liquidityFeeBps) / 10000;
        uint256 fee1 = (params.amount1Desired * liquidityFeeBps) / 10000;
        uint256 net0 = params.amount0Desired - fee0;
        uint256 net1 = params.amount1Desired - fee1;

        bool ethOnSide0 = msg.value > 0 && isEthSide0;
        bool ethOnSide1 = msg.value > 0 && !isEthSide0;

        // ERC20 fees: accrue in-contract instead of forwarding to feeRecipient
        // inside this call. No outbound transfer to a third party happens
        // in the user's own transaction.
        if (!ethOnSide0 && params.amount0Desired > 0) {
            IERC20(params.token0).safeTransferFrom(msg.sender, address(this), params.amount0Desired);
            if (fee0 > 0) {
                accruedFees[params.token0] += fee0;
                emit FeesAccrued(params.token0, fee0);
            }
            IERC20(params.token0).forceApprove(address(positionManager), net0);
        }
        if (!ethOnSide1 && params.amount1Desired > 0) {
            IERC20(params.token1).safeTransferFrom(msg.sender, address(this), params.amount1Desired);
            if (fee1 > 0) {
                accruedFees[params.token1] += fee1;
                emit FeesAccrued(params.token1, fee1);
            }
            IERC20(params.token1).forceApprove(address(positionManager), net1);
        }

        // Native ETH fee: kept in contract balance, accrued under address(0),
        // not forwarded anywhere during this call.
        uint256 ethFee = ethOnSide0 ? fee0 : (ethOnSide1 ? fee1 : 0);
        uint256 ethNet = msg.value - ethFee;
        if (ethFee > 0) {
            accruedFees[address(0)] += ethFee;
            emit FeesAccrued(address(0), ethFee);
        }

        IPositionManagerV3.MintParams memory netParams = params;
        netParams.amount0Desired = net0;
        netParams.amount1Desired = net1;

        (tokenId, liquidity, amount0, amount1) = positionManager.mint{value: ethNet}(netParams);

        positionManager.refundETH();

        // Leftover must exclude the ETH fee we just accrued and intentionally
        // kept in the contract — otherwise it would be mistakenly refunded
        // back to the caller as "unused" balance.
        uint256 leftoverEth = address(this).balance - balanceBefore - ethFee;
        if (leftoverEth > 0) {
            (bool sentBack, ) = msg.sender.call{value: leftoverEth}("");
            require(sentBack, "refund failed");
        }

        uint256 refund0 = net0 - amount0;
        uint256 refund1 = net1 - amount1;

        if (!ethOnSide0 && params.amount0Desired > 0) {
            IERC20(params.token0).forceApprove(address(positionManager), 0);
            if (refund0 > 0) IERC20(params.token0).safeTransfer(msg.sender, refund0);
        }
        if (!ethOnSide1 && params.amount1Desired > 0) {
            IERC20(params.token1).forceApprove(address(positionManager), 0);
            if (refund1 > 0) IERC20(params.token1).safeTransfer(msg.sender, refund1);
        }

        emit LiquidityMinted(msg.sender, tokenId, amount0, amount1, fee0, fee1, refund0, refund1);
    }

    /// @notice Permissionless — anyone can trigger the fee sweep to feeRecipient
    /// for a given token. Ensures fees are never stuck waiting on an admin
    /// action, same design as FeeLocker.collectAndDistribute.
    function claimFees(address token) external nonReentrant {
        uint256 amount = accruedFees[token];
        if (amount == 0) return;
        accruedFees[token] = 0;

        if (token == address(0)) {
            (bool sent, ) = feeRecipient.call{value: amount}("");
            require(sent, "claim failed");
        } else {
            IERC20(token).safeTransfer(feeRecipient, amount);
        }
        emit FeesClaimed(token, amount, msg.sender);
    }

    function setLiquidityFeeBps(uint256 _bps) external onlyOwner {
        require(_bps <= MAX_FEE_BPS, "fee too high");
        liquidityFeeBps = _bps;
        emit FeeParamsUpdated(_bps, feeRecipient);
    }

    function setFeeRecipient(address _recipient) external onlyOwner {
        if (_recipient == address(0)) revert ZeroAddress();
        feeRecipient = _recipient;
        emit FeeParamsUpdated(liquidityFeeBps, _recipient);
    }

    /// @dev Only rescues balance beyond what's accrued-but-unclaimed, so this
    /// can never be used to skim fees owed to feeRecipient.
    function rescueERC20(address token, address to, uint256 amount) external onlyOwner {
        uint256 free = IERC20(token).balanceOf(address(this)) - accruedFees[token];
        require(amount <= free, "would touch accrued fees");
        IERC20(token).safeTransfer(to, amount);
    }

    function rescueETH(address to, uint256 amount) external onlyOwner {
        uint256 free = address(this).balance - accruedFees[address(0)];
        require(amount <= free, "would touch accrued fees");
        (bool sent, ) = to.call{value: amount}("");
        require(sent, "rescue failed");
    }

    receive() external payable {}
}
