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
        // Fix: snapshot balance net of this call's own msg.value, so any
        // ETH sent to this contract by an unrelated prior transaction isn't
        // swept up and mistakenly forwarded to this caller as "leftover".
        uint256 balanceBefore = address(this).balance - msg.value;

        uint256 fee0 = (params.amount0Desired * liquidityFeeBps) / 10000;
        uint256 fee1 = (params.amount1Desired * liquidityFeeBps) / 10000;
        uint256 net0 = params.amount0Desired - fee0;
        uint256 net1 = params.amount1Desired - fee1;

        bool ethOnSide0 = msg.value > 0 && isEthSide0;
        bool ethOnSide1 = msg.value > 0 && !isEthSide0;

        if (!ethOnSide0 && params.amount0Desired > 0) {
            IERC20(params.token0).safeTransferFrom(msg.sender, address(this), params.amount0Desired);
            if (fee0 > 0) IERC20(params.token0).safeTransfer(feeRecipient, fee0);
            IERC20(params.token0).forceApprove(address(positionManager), net0);
        }
        if (!ethOnSide1 && params.amount1Desired > 0) {
            IERC20(params.token1).safeTransferFrom(msg.sender, address(this), params.amount1Desired);
            if (fee1 > 0) IERC20(params.token1).safeTransfer(feeRecipient, fee1);
            IERC20(params.token1).forceApprove(address(positionManager), net1);
        }

        uint256 ethFee = ethOnSide0 ? fee0 : (ethOnSide1 ? fee1 : 0);
        uint256 ethNet = msg.value - ethFee;
        if (ethFee > 0) {
            (bool sentFee, ) = feeRecipient.call{value: ethFee}("");
            require(sentFee, "fee transfer failed");
        }

        IPositionManagerV3.MintParams memory netParams = params;
        netParams.amount0Desired = net0;
        netParams.amount1Desired = net1;

        (tokenId, liquidity, amount0, amount1) = positionManager.mint{value: ethNet}(netParams);

        positionManager.refundETH();

        // Fix: leftover is now the delta since this call started, not the
        // contract's absolute balance — any pre-existing/unrelated ETH sitting
        // in the contract from a prior stray transfer is no longer swept to
        // this caller.
        uint256 leftoverEth = address(this).balance - balanceBefore;
        if (leftoverEth > 0) {
            (bool sentBack, ) = msg.sender.call{value: leftoverEth}("");
            require(sentBack, "refund failed");
        }

        // Fix H3 : rembourser le dust ERC20 non consommé par le mint, et
        // remettre les approbations résiduelles à zéro plutôt que de les
        // laisser vivantes indéfiniment sur le NFPM.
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

    function rescueERC20(address token, address to, uint256 amount) external onlyOwner {
        IERC20(token).safeTransfer(to, amount);
    }

    function rescueETH(address to, uint256 amount) external onlyOwner {
        (bool sent, ) = to.call{value: amount}("");
        require(sent, "rescue failed");
    }

    receive() external payable {}
}
