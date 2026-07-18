// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchToken, LauncherTypes} from "./LaunchToken.sol";
import {FeeLocker} from "./FeeLocker.sol";
import {IWETH9} from "./interfaces/IWETH9.sol";
import {IUniswapV3Factory} from "./interfaces/IUniswapV3Factory.sol";
import {IUniswapV3Pool} from "./interfaces/IUniswapV3Pool.sol";
import {INonfungiblePositionManager} from "./interfaces/INonfungiblePositionManager.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {TickMath} from "./libraries/TickMath.sol";

/// @title LaunchFactory
/// @notice Atomically deploys a token, seeds single-sided Uniswap V3 liquidity,
///         permanently locks the position in FeeLocker, and optionally executes
///         a creator "first buy" against the freshly seeded pool — all in one
///         transaction. Includes on-chain anti-spam controls: per-wallet
///         cooldown, minimum wallet balance, and ticker uniqueness.
contract LaunchFactory is ReentrancyGuard, Ownable2Step {
    IUniswapV3Factory public immutable uniswapFactory;
    INonfungiblePositionManager public immutable positionManager;
    IWETH9 public immutable weth;
    ISwapRouter02 public immutable swapRouter;
    FeeLocker public immutable feeLocker;

    uint24 public constant POOL_FEE = 10000; // 1%
    uint256 public constant PROJECT_SUPPLY = 1_000_000_000 ether;

    // Tick spacing for the 1% fee tier is 200; these bounds must be multiples of 200.
    // Updated so initial market cap is ~1.35 ETH instead of the old ~0.1 ETH.
    int24 public constant TICK_LOWER_BELOW = -204200;
    int24 public constant TICK_UPPER_BELOW = -46000;
    int24 public constant TICK_LOWER_ABOVE = 46000;
    int24 public constant TICK_UPPER_ABOVE = 204200;

    // --- Anti-spam parameters (tunable by admin, bounded) ---
    uint256 public launchCooldown = 1 hours;
    uint256 public minWalletBalance = 0.02 ether;
    uint256 public launchFee = 0 ether;

    mapping(address => uint256) public lastLaunchAt;
    mapping(bytes32 => bool) public tickerTaken;

    uint256 public nextPositionId;

    event TokenLaunched(
        uint256 indexed positionId,
        address indexed token,
        address indexed creator,
        string name,
        string symbol,
        uint256 nftTokenId,
        address pool
    );

    error CooldownActive(uint256 availableAt);
    error InsufficientWalletBalance();
    error TickerTaken();
    error InsufficientLaunchFee();
    error InvalidTicker();
    error InsufficientValue();

    constructor(
        address _uniswapFactory,
        address _positionManager,
        address _weth,
        address _admin,
        address _platformRecipient,
        address _swapRouter
    ) Ownable(_admin) {
        uniswapFactory = IUniswapV3Factory(_uniswapFactory);
        positionManager = INonfungiblePositionManager(_positionManager);
        weth = IWETH9(_weth);
        swapRouter = ISwapRouter02(_swapRouter);
        // LaunchFactory owns FeeLocker so it can call registerPosition()
        // internally as part of createToken(). Admin-facing FeeLocker
        // controls are exposed below via passthrough functions.
        feeLocker = new FeeLocker(_positionManager, _platformRecipient, address(this));
    }

    /// @notice Launch a new token: mint supply, seed single-sided V3 liquidity,
    ///         lock the position forever, and optionally execute a first buy
    ///         for the creator against the pool immediately after seeding.
    /// @param firstBuyAmount Amount of ETH (in wei) to spend buying the newly
    ///        launched token immediately after liquidity is seeded. Pass 0 to
    ///        skip. msg.value must cover launchFee + firstBuyAmount.
    function createToken(
        string calldata name,
        string calldata symbol,
        uint256 firstBuyAmount,
        LauncherTypes.TokenInfo calldata info
    )
        external
        payable
        nonReentrant
        returns (address token, uint256 positionId)
    {
        _enforceAntiSpam(symbol);
        if (msg.value < launchFee + firstBuyAmount) revert InsufficientValue();

        token = address(new LaunchToken(name, symbol, address(this), info));

        (address token0, address token1) = token < address(weth)
            ? (token, address(weth))
            : (address(weth), token);

        address pool = uniswapFactory.getPool(token0, token1, POOL_FEE);
        if (pool == address(0)) {
            pool = uniswapFactory.createPool(token0, token1, POOL_FEE);
            uint160 sqrtPriceX96 = _initialSqrtPrice(token0, token);
            IUniswapV3Pool(pool).initialize(sqrtPriceX96);
        }

        (int24 tickLower, int24 tickUpper) = _singleSidedRange(token0, token);

        IERC20(token).approve(address(positionManager), PROJECT_SUPPLY);

        uint256 amount0Desired = token0 == token ? PROJECT_SUPPLY : 0;
        uint256 amount1Desired = token0 == token ? 0 : PROJECT_SUPPLY;

        (uint256 nftTokenId, , , ) = positionManager.mint(
            INonfungiblePositionManager.MintParams({
                token0: token0,
                token1: token1,
                fee: POOL_FEE,
                tickLower: tickLower,
                tickUpper: tickUpper,
                amount0Desired: amount0Desired,
                amount1Desired: amount1Desired,
                amount0Min: 0,
                amount1Min: 0,
                recipient: address(feeLocker),
                deadline: block.timestamp
            })
        );

        positionId = nextPositionId++;
        feeLocker.registerPosition(positionId, nftTokenId, token, address(weth), msg.sender);

        // Optional creator first buy, executed against the pool right after
        // liquidity goes live so the creator can be the very first holder.
        if (firstBuyAmount > 0) {
            weth.deposit{value: firstBuyAmount}();
            weth.approve(address(swapRouter), firstBuyAmount);
            swapRouter.exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: address(weth),
                    tokenOut: token,
                    fee: POOL_FEE,
                    recipient: msg.sender,
                    amountIn: firstBuyAmount,
                    amountOutMinimum: 0,
                    sqrtPriceLimitX96: 0
                })
            );
        }

        emit TokenLaunched(positionId, token, msg.sender, name, symbol, nftTokenId, pool);
    }

    // ---------------------------------------------------------------
    // Anti-spam internals
    // ---------------------------------------------------------------

    function _enforceAntiSpam(string calldata symbol) internal {
        if (msg.sender.balance < minWalletBalance) revert InsufficientWalletBalance();

        uint256 nextAvailable = lastLaunchAt[msg.sender] + launchCooldown;
        if (block.timestamp < nextAvailable) revert CooldownActive(nextAvailable);
        lastLaunchAt[msg.sender] = block.timestamp;

        if (bytes(symbol).length == 0 || bytes(symbol).length > 12) revert InvalidTicker();

        bytes32 tickerHash = keccak256(bytes(_toLower(symbol)));
        if (tickerTaken[tickerHash]) revert TickerTaken();
        tickerTaken[tickerHash] = true;
    }

    function _toLower(string calldata s) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        for (uint256 i = 0; i < b.length; i++) {
            if (b[i] >= 0x41 && b[i] <= 0x5A) b[i] = bytes1(uint8(b[i]) + 32);
        }
        return string(b);
    }

    /// @dev Simplified placeholder pricing — sets an initial ratio via a fixed
    ///      tick. Production version should derive this from a configurable
    ///      target valuation rather than a hardcoded constant.
    function _initialSqrtPrice(address token0, address projectToken) internal pure returns (uint160) {
        return token0 == projectToken
            ? TickMath.getSqrtRatioAtTick(TICK_LOWER_BELOW)
            : TickMath.getSqrtRatioAtTick(TICK_UPPER_ABOVE);
    }

    function _singleSidedRange(address token0, address projectToken)
        internal
        pure
        returns (int24 tickLower, int24 tickUpper)
    {
        if (token0 == projectToken) {
            tickLower = TICK_LOWER_BELOW;
            tickUpper = TICK_UPPER_BELOW;
        } else {
            tickLower = TICK_LOWER_ABOVE;
            tickUpper = TICK_UPPER_ABOVE;
        }
    }

    // ---------------------------------------------------------------
    // Admin controls — bounded, cannot touch locked positions or user funds
    // ---------------------------------------------------------------

    function setLaunchCooldown(uint256 newCooldown) external onlyOwner {
        require(newCooldown <= 1 days, "cooldown too long");
        launchCooldown = newCooldown;
    }

    function setMinWalletBalance(uint256 newMin) external onlyOwner {
        minWalletBalance = newMin;
    }

    function setLaunchFee(uint256 newFee) external onlyOwner {
        require(newFee <= 0.05 ether, "fee too high");
        launchFee = newFee;
    }

    function withdrawLaunchFees(address to) external onlyOwner {
        (bool success, ) = payable(to).call{value: address(this).balance}("");
        require(success, "withdraw failed");
    }

    // ---------------------------------------------------------------
    // FeeLocker passthrough controls
    // ---------------------------------------------------------------
    // FeeLocker's owner is this contract, so any admin-facing FeeLocker
    // function must be bridged here for the human admin to reach it.

    /// @notice Update the platform's fee-recipient address on FeeLocker.
    function setFeeLockerPlatformRecipient(address newRecipient) external onlyOwner {
        feeLocker.setPlatformRecipient(newRecipient);
    }

    /// @notice Begin transferring FeeLocker ownership away from this factory
    ///         (e.g. to a new LaunchFactory version, or directly to a
    ///         human-controlled admin/multisig). Uses Ownable2Step, so the
    ///         new owner must separately call feeLocker.acceptOwnership().
    function transferFeeLockerOwnership(address newOwner) external onlyOwner {
        feeLocker.transferOwnership(newOwner);
    }
}
