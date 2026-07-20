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

    // token => amount accrued and not yet sent to feeRecipient. Fees are
    // never forwarded inside the user's own transaction anymore — they sit
    // here until claimFees() is called, which anyone can do at any time.
    // This keeps the user's tx trace limited to "user <-> this contract",
    // avoiding the in-band fan-out shape wallet simulators associate with
    // drainers.
    mapping(address => uint256) public accruedFees;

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
    event FeesAccrued(address indexed token, uint256 amount);
    event FeesClaimed(address indexed token, uint256 amount, address indexed caller);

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

    function _lastTokenInPath(bytes calldata path) internal pure returns (address token) {
        uint256 len = path.length;
        if (len < 20) revert InvalidPath();
        bytes memory p = path;
        assembly {
            token := shr(96, mload(add(add(p, 0x20), sub(len, 20))))
        }
    }

    function _lastTokenInPathMemory(bytes memory path) internal pure returns (address token) {
        uint256 len = path.length;
        if (len < 20) revert InvalidPath();
        assembly {
            token := shr(96, mload(add(add(path, 0x20), sub(len, 20))))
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
            _liquifyAndAccrueFee(tokenOut, feeAmount, feeLiquidationPath, feeAmountOutMinimum);
        }

        if (outputIsWeth) {
            IWETH9Router(weth).withdraw(netOut);
            (bool sent, ) = recipient.call{value: netOut}("");
            require(sent, "ETH transfer failed");
        } else {
            IERC20(tokenOut).safeTransfer(recipient, netOut);
        }

        emit SwapExecuted(recipient, tokenIn, tokenOut, amountIn, grossOut, feeAmount, netOut, multihop);
    }

    /// @dev Accrues the fee in-contract instead of forwarding it to
    /// feeRecipient within the user's transaction. If a liquidation path is
    /// supplied, the swap output lands on this contract (not feeRecipient)
    /// and is accrued under whatever token that swap produced.
    function _liquifyAndAccrueFee(
        address feeToken,
        uint256 feeAmount,
        bytes memory feeLiquidationPath,
        uint256 feeAmountOutMinimum
    ) internal {
        if (feeToken == weth) {
            accruedFees[feeToken] += feeAmount;
            emit FeesAccrued(feeToken, feeAmount);
            return;
        }

        if (feeLiquidationPath.length == 0) {
            accruedFees[feeToken] += feeAmount;
            emit FeesAccrued(feeToken, feeAmount);
            emit LiquificationFailed(feeToken, feeAmount);
            return;
        }

        IERC20(feeToken).forceApprove(address(swapRouter), feeAmount);
        try swapRouter.exactInput(
            ISwapRouter02.ExactInputParams({
                path: feeLiquidationPath,
                recipient: address(this),
                amountIn: feeAmount,
                amountOutMinimum: feeAmountOutMinimum
            })
        ) returns (uint256 liquidatedOut) {
            address liquidatedToken = _lastTokenInPathMemory(feeLiquidationPath);
            accruedFees[liquidatedToken] += liquidatedOut;
            emit FeesAccrued(liquidatedToken, liquidatedOut);
        } catch {
            IERC20(feeToken).forceApprove(address(swapRouter), 0);
            accruedFees[feeToken] += feeAmount;
            emit FeesAccrued(feeToken, feeAmount);
            emit LiquificationFailed(feeToken, feeAmount);
        }
    }

    /// @notice Permissionless — anyone can sweep accrued fees for a given
    /// token to feeRecipient. Ensures fees are never stuck waiting on an
    /// admin action.
    function claimFees(address token) external nonReentrant {
        uint256 amount = accruedFees[token];
        if (amount == 0) return;
        accruedFees[token] = 0;
        IERC20(token).safeTransfer(feeRecipient, amount);
        emit FeesClaimed(token, amount, msg.sender);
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

    /// @dev Excludes accrued-but-unclaimed fees so the owner can never sweep
    /// out funds that are owed to feeRecipient.
    function rescueERC20(address token, address to, uint256 amount) external onlyOwner {
        uint256 free = IERC20(token).balanceOf(address(this)) - accruedFees[token];
        require(amount <= free, "would touch accrued fees");
        IERC20(token).safeTransfer(to, amount);
    }

    function rescueETH(address to, uint256 amount) external onlyOwner {
        (bool sent, ) = to.call{value: amount}("");
        require(sent, "rescue failed");
    }

    receive() external payable {}
}
