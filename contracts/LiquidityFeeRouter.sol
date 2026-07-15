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

/// @title LiquidityFeeRouter
/// @notice Sits in front of the Uniswap V3 NonfungiblePositionManager. Pulls
///         the caller's token0/token1 amounts, skims liquidityFeeBps off each
///         side, forwards the fee slices to feeRecipient, and mints the
///         position with the net amounts — NFT still goes to the caller.
///         Mirrors PlatformFeeRouterV2's fee model (same default bps) so the
///         platform's cut is consistent between swapping and staking.
contract LiquidityFeeRouter is ReentrancyGuard, Ownable2Step {
    using SafeERC20 for IERC20;

    IPositionManagerV3 public immutable positionManager;
    address public immutable weth;
    address public feeRecipient;
    uint256 public liquidityFeeBps = 30; // 0.30% — matches PlatformFeeRouterV2's default
    uint256 public constant MAX_FEE_BPS = 300;

    event LiquidityMinted(
        address indexed user,
        uint256 tokenId,
        uint256 amount0,
        uint256 amount1,
        uint256 fee0,
        uint256 fee1
    );
    event FeeParamsUpdated(uint256 newBps, address newRecipient);

    constructor(address _positionManager, address _weth, address _feeRecipient, address _owner) Ownable(_owner) {
        positionManager = IPositionManagerV3(_positionManager);
        weth = _weth;
        feeRecipient = _feeRecipient;
    }

    /// @param isEthSide0 true if token0 is WETH and the caller is funding it with native ETH
    ///                   (msg.value), false if token1 is the native-ETH side. If neither side
    ///                   is ETH (a token/token pair), pass either value — it's ignored since
    ///                   msg.value will simply be 0.
    function mintWithFee(IPositionManagerV3.MintParams calldata params, bool isEthSide0)
        external
        payable
        nonReentrant
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        uint256 fee0 = (params.amount0Desired * liquidityFeeBps) / 10000;
        uint256 fee1 = (params.amount1Desired * liquidityFeeBps) / 10000;
        uint256 net0 = params.amount0Desired - fee0;
        uint256 net1 = params.amount1Desired - fee1;

        bool ethOnSide0 = msg.value > 0 && isEthSide0;
        bool ethOnSide1 = msg.value > 0 && !isEthSide0;

        // Pull the non-ETH side via transferFrom (user must approve THIS router,
        // not the NFPM, since this contract is now the one calling transferFrom).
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

        // ETH side: skim its fee slice straight from msg.value, forward the rest as the mint's value.
        uint256 ethFee = ethOnSide0 ? fee0 : (ethOnSide1 ? fee1 : 0);
        uint256 ethNet = msg.value - ethFee;
        if (ethFee > 0) {
            (bool sentFee, ) = feeRecipient.call{value: ethFee}("");
            require(sentFee, "fee transfer failed");
        }

        IPositionManagerV3.MintParams memory netParams = params;
        netParams.amount0Desired = net0;
        netParams.amount1Desired = net1;
        // amount mins are left as passed in by the frontend, already computed against net amounts

        (tokenId, liquidity, amount0, amount1) = positionManager.mint{value: ethNet}(netParams);

        // Sweep back any unused ETH (from slippage) that the NFPM refunded to this
        // contract, then forward it to the actual depositor.
        positionManager.refundETH();
        uint256 leftover = address(this).balance;
        if (leftover > 0) {
            (bool sentBack, ) = msg.sender.call{value: leftover}("");
            require(sentBack, "refund failed");
        }

        emit LiquidityMinted(msg.sender, tokenId, amount0, amount1, fee0, fee1);
    }

    function setLiquidityFeeBps(uint256 _bps) external onlyOwner {
        require(_bps <= MAX_FEE_BPS, "fee too high");
        liquidityFeeBps = _bps;
        emit FeeParamsUpdated(_bps, feeRecipient);
    }

    function setFeeRecipient(address _recipient) external onlyOwner {
        feeRecipient = _recipient;
        emit FeeParamsUpdated(liquidityFeeBps, _recipient);
    }

    receive() external payable {}
}
