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
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
    function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);
}

interface IWETH9Router {
    function deposit() external payable;
    function withdraw(uint256) external;
}

/// @title PlatformFeeRouterV2
/// @notice Adds Uniswap V3 multi-hop support (exactInput with a packed path)
///         on top of the original single-hop router, and settles every
///         platform fee in WETH regardless of which token the swap actually
///         ended in ("liquification"). Callers must supply the fee-token ->
///         WETH path off-chain (the frontend already runs the same route
///         finder for the main swap, so this is a second cheap lookup, not
///         new infrastructure).
contract PlatformFeeRouterV2 is ReentrancyGuard, Ownable2Step {
    using SafeERC20 for IERC20;

    ISwapRouter02 public immutable swapRouter;
    address public immutable weth;
    address public feeRecipient;
    uint256 public swapFeeBps = 30;
    uint256 public constant MAX_FEE_BPS = 300;

    event SwapExecuted(
        address indexed user,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 grossOut,
        uint256 feeAmount,
        uint256 netOut,
        bool multihop
    );
    event FeeParamsUpdated(uint256 newBps, address newRecipient);
    event LiquificationFailed(address feeToken, uint256 amount);

    constructor(address _swapRouter, address _weth, address _feeRecipient, address _owner) Ownable(_owner) {
        swapRouter = ISwapRouter02(_swapRouter);
        weth = _weth;
        feeRecipient = _feeRecipient;
    }

    // ================= Single-hop (kept, cheaper gas for direct pairs) =================

    function swapExactETHForToken(
        address tokenOut,
        uint24 fee,
        uint256 amountOutMinimum,
        bytes calldata feeLiquidationPath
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
                sqrtPriceLimitX96: 0
            })
        );
        netOut = _settle(tokenOut, weth, grossOut, feeLiquidationPath, msg.sender, false, false);
    }

    function swapExactTokenForETH(
        address tokenIn,
        uint24 fee,
        uint256 amountIn,
        uint256 amountOutMinimum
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
                sqrtPriceLimitX96: 0
            })
        );
        netOut = _settle(weth, tokenIn, grossOut, "", msg.sender, true, false);
    }

    // ================= Multi-hop =================

    /// path must start with WETH (funded by msg.value).
    function swapExactETHForTokenMultihop(
        bytes calldata path,
        address tokenOut,
        uint256 amountOutMinimum,
        bytes calldata feeLiquidationPath
    ) external payable nonReentrant returns (uint256 netOut) {
        require(msg.value > 0, "zero input");
        uint256 grossOut = swapRouter.exactInput{value: msg.value}(
            ISwapRouter02.ExactInputParams({
                path: path,
                recipient: address(this),
                amountIn: msg.value,
                amountOutMinimum: amountOutMinimum
            })
        );
        netOut = _settle(tokenOut, weth, grossOut, feeLiquidationPath, msg.sender, false, true);
    }

    /// path must end with WETH — router unwraps the net amount to ETH itself.
    function swapExactTokenForETHMultihop(
        bytes calldata path,
        address tokenIn,
        uint256 amountIn,
        uint256 amountOutMinimum
    ) external nonReentrant returns (uint256 netOut) {
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenIn).forceApprove(address(swapRouter), amountIn);
        uint256 grossOut = swapRouter.exactInput(
            ISwapRouter02.ExactInputParams({
                path: path,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: amountOutMinimum
            })
        );
        netOut = _settle(weth, tokenIn, grossOut, "", msg.sender, true, true);
    }

    /// Token -> token, neither end has to be WETH. feeLiquidationPath converts
    /// only the fee slice (tokenOut -> WETH). Pass empty bytes if tokenOut == WETH.
    function swapExactTokenForTokenMultihop(
        bytes calldata path,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOutMinimum,
        bytes calldata feeLiquidationPath
    ) external nonReentrant returns (uint256 netOut) {
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenIn).forceApprove(address(swapRouter), amountIn);
        uint256 grossOut = swapRouter.exactInput(
            ISwapRouter02.ExactInputParams({
                path: path,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: amountOutMinimum
            })
        );
        netOut = _settle(tokenOut, tokenIn, grossOut, feeLiquidationPath, msg.sender, false, true);
    }

    // ================= Internal settlement + liquifier =================

    function _settle(
        address tokenOut,
        address tokenIn,
        uint256 grossOut,
        bytes memory feeLiquidationPath,
        address recipient,
        bool outputIsWeth,
        bool multihop
    ) internal returns (uint256 netOut) {
        uint256 feeAmount = (grossOut * swapFeeBps) / 10000;
        netOut = grossOut - feeAmount;

        if (feeAmount > 0) {
            _liquifyAndForwardFee(tokenOut, feeAmount, feeLiquidationPath);
        }

        if (outputIsWeth) {
            IWETH9Router(weth).withdraw(netOut);
            (bool sent, ) = recipient.call{value: netOut}("");
            require(sent, "ETH transfer failed");
        } else {
            IERC20(tokenOut).safeTransfer(recipient, netOut);
        }

        emit SwapExecuted(recipient, tokenIn, tokenOut, 0, grossOut, feeAmount, netOut, multihop);
    }

    /// Converts the fee slice to WETH whenever the collected token isn't
    /// already WETH. Falls back to forwarding the raw token — and emits
    /// LiquificationFailed for ops visibility — if no path was supplied or
    /// the conversion swap reverts, so a bad quote on the fee leg can never
    /// block or revert the user's actual swap.
    function _liquifyAndForwardFee(
        address feeToken,
        uint256 feeAmount,
        bytes memory feeLiquidationPath
    ) internal {
        if (feeToken == weth) {
            IERC20(feeToken).safeTransfer(feeRecipient, feeAmount);
            return;
        }

        if (feeLiquidationPath.length == 0) {
            IERC20(feeToken).safeTransfer(feeRecipient, feeAmount);
            emit LiquificationFailed(feeToken, feeAmount);
            return;
        }

        IERC20(feeToken).forceApprove(address(swapRouter), feeAmount);
        try swapRouter.exactInput(
            ISwapRouter02.ExactInputParams({
                path: feeLiquidationPath,
                recipient: feeRecipient,
                amountIn: feeAmount,
                amountOutMinimum: 0
            })
        ) {
            // swapRouter sent WETH directly to feeRecipient
        } catch {
            IERC20(feeToken).forceApprove(address(swapRouter), 0);
            IERC20(feeToken).safeTransfer(feeRecipient, feeAmount);
            emit LiquificationFailed(feeToken, feeAmount);
        }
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

    receive() external payable {}
}
