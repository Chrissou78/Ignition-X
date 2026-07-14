// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

contract PlatformFeeRouter is ReentrancyGuard, Ownable2Step {
    using SafeERC20 for IERC20;

    ISwapRouter02 public immutable swapRouter;
    address public feeRecipient;
    uint256 public swapFeeBps = 30;
    uint256 public constant MAX_FEE_BPS = 300;

    event SwapExecuted(address indexed user, address tokenIn, address tokenOut, uint256 amountIn, uint256 grossOut, uint256 feeAmount, uint256 netOut);
    event FeeParamsUpdated(uint256 newBps, address newRecipient);

    constructor(address _swapRouter, address _feeRecipient, address _owner) Ownable(_owner) {
        swapRouter = ISwapRouter02(_swapRouter);
        feeRecipient = _feeRecipient;
    }

    function swapExactETHForToken(
        address tokenOut,
        uint24 fee,
        uint256 amountOutMinimum,
        uint160 sqrtPriceLimitX96,
        address weth
    ) external payable nonReentrant returns (uint256 netOut) {
        require(msg.value > 0, "zero input");

        uint256 grossOut = swapRouter.exactInputSingle{value: msg.value}(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: weth,
                tokenOut: tokenOut,
                fee: fee,
                recipient: address(this),
                amountIn: msg.value,
                amountOutMinimum: amountOutMinimum,
                sqrtPriceLimitX96: sqrtPriceLimitX96
            })
        );

        uint256 feeAmount = (grossOut * swapFeeBps) / 10000;
        netOut = grossOut - feeAmount;

        if (feeAmount > 0) IERC20(tokenOut).safeTransfer(feeRecipient, feeAmount);
        IERC20(tokenOut).safeTransfer(msg.sender, netOut);

        emit SwapExecuted(msg.sender, weth, tokenOut, msg.value, grossOut, feeAmount, netOut);
    }

    function swapExactTokenForETH(
        address tokenIn,
        uint24 fee,
        uint256 amountIn,
        uint256 amountOutMinimum,
        uint160 sqrtPriceLimitX96,
        address weth
    ) external nonReentrant returns (uint256 netOut) {
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenIn).forceApprove(address(swapRouter), amountIn);

        uint256 grossOut = swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: weth,
                fee: fee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: amountOutMinimum,
                sqrtPriceLimitX96: sqrtPriceLimitX96
            })
        );

        uint256 feeAmount = (grossOut * swapFeeBps) / 10000;
        netOut = grossOut - feeAmount;

        IERC20(weth).safeTransfer(feeRecipient, feeAmount);
        IERC20(weth).safeTransfer(msg.sender, netOut);
    }

    function setSwapFeeBps(uint256 _bps) external onlyOwner {
        require(_bps <= MAX_FEE_BPS, "fee too high");
        swapFeeBps = _bps;
        emit FeeParamsUpdated(_bps, feeRecipient);
    }

    function setFeeRecipient(address _recipient) external onlyOwner {
        feeRecipient = _recipient;
        emit FeeParamsUpdated(swapFeeBps, _recipient);
    }
}
