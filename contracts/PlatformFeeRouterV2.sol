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

    error InvalidPath();
    error ZeroAddress();

    constructor(address _swapRouter, address _weth, address _feeRecipient, address _owner) Ownable(_owner) {
        if (_swapRouter == address(0) || _weth == address(0) || _feeRecipient == address(0)) revert ZeroAddress();
        swapRouter = ISwapRouter02(_swapRouter);
        weth = _weth;
        feeRecipient = _feeRecipient;
    }

    // ================= Single-hop =================

    function swapExactETHForToken(
        address tokenOut,
        uint24 fee,
        uint256 amountOutMinimum,
        bytes calldata feeLiquidationPath,
        uint256 feeAmountOutMinimum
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
        netOut = _settle(tokenOut, weth, msg.value, grossOut, feeLiquidationPath, feeAmountOutMinimum, msg.sender, false, false);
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
        netOut = _settle(weth, tokenIn, amountIn, grossOut, "", 0, msg.sender, true, false);
    }

    // ================= Multi-hop =================
    // Fix H2 : tokenOut n'est plus un paramètre séparé — il est toujours
    // dérivé du path lui-même via _lastTokenInPath, donc il ne peut plus
    // jamais diverger de la sortie réelle du swap.

    function swapExactETHForTokenMultihop(
        bytes calldata path,
        uint256 amountOutMinimum,
        bytes calldata feeLiquidationPath,
        uint256 feeAmountOutMinimum
    ) external payable nonReentrant returns (uint256 netOut) {
        require(msg.value > 0, "zero input");
        address tokenOut = _lastTokenInPath(path);
        uint256 grossOut = swapRouter.exactInput{value: msg.value}(
            ISwapRouter02.ExactInputParams({
                path: path,
                recipient: address(this),
                amountIn: msg.value,
                amountOutMinimum: amountOutMinimum
            })
        );
        netOut = _settle(tokenOut, weth, msg.value, grossOut, feeLiquidationPath, feeAmountOutMinimum, msg.sender, false, true);
    }

    function swapExactTokenForETHMultihop(
        bytes calldata path,
        address tokenIn,
        uint256 amountIn,
        uint256 amountOutMinimum
    ) external nonReentrant returns (uint256 netOut) {
        // path doit se terminer par WETH ; on le vérifie plutôt que de le supposer.
        if (_lastTokenInPath(path) != weth) revert InvalidPath();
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
        netOut = _settle(weth, tokenIn, amountIn, grossOut, "", 0, msg.sender, true, true);
    }

    function swapExactTokenForTokenMultihop(
        bytes calldata path,
        address tokenIn,
        uint256 amountIn,
        uint256 amountOutMinimum,
        bytes calldata feeLiquidationPath,
        uint256 feeAmountOutMinimum
    ) external nonReentrant returns (uint256 netOut) {
        address tokenOut = _lastTokenInPath(path);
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
        netOut = _settle(tokenOut, tokenIn, amountIn, grossOut, feeLiquidationPath, feeAmountOutMinimum, msg.sender, false, true);
    }

    /// @dev Extrait les 20 derniers octets d'un path Uniswap V3 encodé
    ///      (address(20) + fee(3), répété, terminé par address(20)).
    function _lastTokenInPath(bytes calldata path) internal pure returns (address token) {
        uint256 len = path.length;
        if (len < 20) revert InvalidPath();
        bytes memory p = path;
        assembly {
            token := shr(96, mload(add(add(p, 0x20), sub(len, 20))))
        }
    }

    // ================= Internal settlement =================

    function _settle(
        address tokenOut,
        address tokenIn,
        uint256 amountIn,
        uint256 grossOut,
        bytes memory feeLiquidationPath,
        uint256 feeAmountOutMinimum,
        address recipient,
        bool outputIsWeth,
        bool multihop
    ) internal returns (uint256 netOut) {
        uint256 feeAmount = (grossOut * swapFeeBps) / 10000;
        netOut = grossOut - feeAmount;

        if (feeAmount > 0) {
            _liquifyAndForwardFee(tokenOut, feeAmount, feeLiquidationPath, feeAmountOutMinimum);
        }

        if (outputIsWeth) {
            IWETH9Router(weth).withdraw(netOut);
            (bool sent, ) = recipient.call{value: netOut}("");
            require(sent, "ETH transfer failed");
        } else {
            IERC20(tokenOut).safeTransfer(recipient, netOut);
        }

        // fix L6 : amountIn réel, plus jamais 0 en dur.
        emit SwapExecuted(recipient, tokenIn, tokenOut, amountIn, grossOut, feeAmount, netOut, multihop);
    }

    function _liquifyAndForwardFee(
        address feeToken,
        uint256 feeAmount,
        bytes memory feeLiquidationPath,
        uint256 feeAmountOutMinimum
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
        // Fix: real slippage floor instead of amountOutMinimum: 0. If the
        // swap can't clear this minimum (e.g. a sandwich attempt), it
        // reverts and the existing catch block below falls back to sending
        // the raw, unliquidated fee token instead — so this can't cause a
        // stuck transaction, it just avoids silently accepting a terrible
        // price when one is attempted.
        try swapRouter.exactInput(
            ISwapRouter02.ExactInputParams({
                path: feeLiquidationPath,
                recipient: feeRecipient,
                amountIn: feeAmount,
                amountOutMinimum: feeAmountOutMinimum
            })
        ) {
            // ok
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
        require(_recipient != address(0), "zero recipient");
        feeRecipient = _recipient;
        emit FeeParamsUpdated(swapFeeBps, _recipient);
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
