// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {LaunchToken, LauncherTypes} from "./LaunchToken.sol";
import {FeeLocker} from "./FeeLocker.sol";
import {StakingPoolFactory} from "./StakingPoolFactory.sol";
import {StakingPool} from "./StakingPool.sol";
import {IWETH9} from "./interfaces/IWETH9.sol";
import {IUniswapV3Factory} from "./interfaces/IUniswapV3Factory.sol";
import {IUniswapV3Pool} from "./interfaces/IUniswapV3Pool.sol";
import {INonfungiblePositionManager} from "./interfaces/INonfungiblePositionManager.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {TickMath} from "./libraries/TickMath.sol";

contract LaunchFactory is ReentrancyGuard, Ownable2Step {
    IUniswapV3Factory public immutable uniswapFactory;
    INonfungiblePositionManager public immutable positionManager;
    IWETH9 public immutable weth;
    ISwapRouter02 public immutable swapRouter;
    FeeLocker public immutable feeLocker;
    StakingPoolFactory public immutable stakingPoolFactory;

    uint24 public constant POOL_FEE = 10000; // 1%
    int24 public constant TICK_SPACING = 200; // fixed by POOL_FEE's tier — every tick below must be a multiple of this
    uint256 public constant PROJECT_SUPPLY = 1_000_000_000 ether;

    // Bonding-curve tick bounds — no longer `constant`. Adjustable via
    // setBondingCurveTicks so recalibrating the curve's shape never needs a
    // contract redeploy again. Only affects tokens launched AFTER a change:
    // createToken() reads these fresh every call, but an already-minted
    // Uniswap position keeps whatever bounds were active at ITS OWN launch
    // forever — positions are immutable once minted, so this can never
    // retroactively affect an existing token.
    // Calibrated so 4.2 ETH raised (GRADUATION_ETH_THRESHOLD in the frontend)
    // coincides with ~80% of PROJECT_SUPPLY sold, leaving ~20% in the LP —
    // see setBondingCurveTicks for how to recalibrate this later.
    int24 public TICK_LOWER_BELOW = -206800;
    int24 public TICK_UPPER_BELOW = -46000;
    int24 public TICK_LOWER_ABOVE = 46000;
    int24 public TICK_UPPER_ABOVE = 206800;

    uint256 public constant PRICE_TOLERANCE_BPS = 500; // 5%
    uint256 public constant MAX_SALT_ATTEMPTS = 8;

    uint256 public launchCooldown = 1 hours;
    uint256 public minWalletBalance = 0.02 ether;
    uint256 public launchFee = 0 ether;

    mapping(address => uint256) public lastLaunchAt;
    mapping(bytes32 => bool) public tickerTaken;
    mapping(bytes32 => address) public tickerOwner;
    mapping(address => address) public stakingPoolOf; // project token -> its StakingPool

    uint256 public nextPositionId;

    event TokenLaunched(
        uint256 indexed positionId,
        address indexed token,
        address indexed creator,
        string name,
        string symbol,
        uint256 nftTokenId,
        address pool,
        address stakingPool
    );
    event TickerReleased(string symbol, address previousOwner);
    event ExcessRefunded(address indexed to, uint256 amount);
    event BondingCurveTicksUpdated(
        int24 tickLowerBelow,
        int24 tickUpperBelow,
        int24 tickLowerAbove,
        int24 tickUpperAbove
    );

    error CooldownActive(uint256 availableAt);
    error InsufficientWalletBalance();
    error TickerTaken();
    error InsufficientLaunchFee();
    error InvalidTicker();
    error InsufficientValue();
    error PoolPriceMismatch();
    error RefundFailed();
    error NoCleanAddressFound();
    error AddressMismatch();
    error ZeroAddress();
    error InvalidTickBounds();

    constructor(
        address _uniswapFactory,
        address _positionManager,
        address _weth,
        address _admin,
        address _platformRecipient,
        address _swapRouter,
        address _stakingPoolFactory
    ) Ownable(_admin) {
        if (_stakingPoolFactory == address(0)) revert ZeroAddress();

        uniswapFactory = IUniswapV3Factory(_uniswapFactory);
        positionManager = INonfungiblePositionManager(_positionManager);
        weth = IWETH9(_weth);
        swapRouter = ISwapRouter02(_swapRouter);
        feeLocker = new FeeLocker(_positionManager, _platformRecipient, address(this));
        stakingPoolFactory = StakingPoolFactory(_stakingPoolFactory);
    }

    function _predictTokenAddress(bytes32 salt, bytes32 bytecodeHash) internal view returns (address) {
        return address(uint160(uint256(keccak256(
            abi.encodePacked(bytes1(0xff), address(this), salt, bytecodeHash)
        ))));
    }

    function createToken(
        string calldata name,
        string calldata symbol,
        uint256 firstBuyAmount,
        uint256 firstBuyAmountOutMinimum,
        LauncherTypes.TokenInfo calldata info
    )
        external
        payable
        nonReentrant
        returns (address token, uint256 positionId)
    {
        _enforceAntiSpam(symbol);
        if (msg.value < launchFee + firstBuyAmount) revert InsufficientValue();

        LauncherTypes.TokenInfo memory safeInfo = info;
        safeInfo.deployer = msg.sender;

        bytes memory bytecode = abi.encodePacked(
            type(LaunchToken).creationCode,
            abi.encode(name, symbol, address(this), safeInfo)
        );
        bytes32 bytecodeHash = keccak256(bytecode);

        bytes32 salt;
        address predictedToken;
        bool found = false;

        for (uint256 attempt = 0; attempt < MAX_SALT_ATTEMPTS; attempt++) {
            salt = keccak256(abi.encodePacked(msg.sender, name, symbol, block.prevrandao, attempt));
            predictedToken = _predictTokenAddress(salt, bytecodeHash);

            (address t0, address t1) = predictedToken < address(weth)
                ? (predictedToken, address(weth))
                : (address(weth), predictedToken);

            if (uniswapFactory.getPool(t0, t1, POOL_FEE) == address(0)) {
                found = true;
                break;
            }
        }
        if (!found) revert NoCleanAddressFound();

        token = address(new LaunchToken{salt: salt}(name, symbol, address(this), safeInfo));
        if (token != predictedToken) revert AddressMismatch();

        (address token0, address token1) = token < address(weth)
            ? (token, address(weth))
            : (address(weth), token);

        uint160 expectedSqrtPriceX96 = _initialSqrtPrice(token0, token);

        address pool = uniswapFactory.getPool(token0, token1, POOL_FEE);
        if (pool == address(0)) {
            pool = uniswapFactory.createPool(token0, token1, POOL_FEE);
            IUniswapV3Pool(pool).initialize(expectedSqrtPriceX96);
            IUniswapV3Pool(pool).increaseObservationCardinalityNext(20);
        } else {
            (uint160 actualSqrtPriceX96, , , , , , ) = IUniswapV3Pool(pool).slot0();
            uint256 lower = (uint256(expectedSqrtPriceX96) * (10000 - PRICE_TOLERANCE_BPS)) / 10000;
            uint256 upper = (uint256(expectedSqrtPriceX96) * (10000 + PRICE_TOLERANCE_BPS)) / 10000;
            if (actualSqrtPriceX96 < lower || actualSqrtPriceX96 > upper) revert PoolPriceMismatch();
        }

        (int24 tickLower, int24 tickUpper) = _singleSidedRange(token0, token);

        IERC20(token).approve(address(positionManager), PROJECT_SUPPLY);

        uint256 amount0Desired = token0 == token ? PROJECT_SUPPLY : 0;
        uint256 amount1Desired = token0 == token ? 0 : PROJECT_SUPPLY;

        uint256 amount0Min = amount0Desired > 0 ? (amount0Desired * 99) / 100 : 0;
        uint256 amount1Min = amount1Desired > 0 ? (amount1Desired * 99) / 100 : 0;

        (uint256 nftTokenId, , , ) = positionManager.mint(
            INonfungiblePositionManager.MintParams({
                token0: token0,
                token1: token1,
                fee: POOL_FEE,
                tickLower: tickLower,
                tickUpper: tickUpper,
                amount0Desired: amount0Desired,
                amount1Desired: amount1Desired,
                amount0Min: amount0Min,
                amount1Min: amount1Min,
                recipient: address(feeLocker),
                deadline: block.timestamp
            })
        );

        positionId = nextPositionId++;

        // Deploy this project's dedicated StakingPool, wire it to FeeLocker,
        // then register the LP position against the pool instead of a creator
        // address — creators receive nothing from LP fees under this design.
        address stakingPool = stakingPoolFactory.deploy(token, address(weth), pool, feeLocker.platformRecipient(), address(this));
        StakingPool(stakingPool).initialize(address(feeLocker), positionId);
        stakingPoolOf[token] = stakingPool;

        feeLocker.registerPosition(positionId, nftTokenId, token, address(weth), stakingPool);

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
                    amountOutMinimum: firstBuyAmountOutMinimum,
                    sqrtPriceLimitX96: 0
                })
            );
        }

        emit TokenLaunched(positionId, token, msg.sender, name, symbol, nftTokenId, pool, stakingPool);

        uint256 spent = launchFee + firstBuyAmount;
        if (msg.value > spent) {
            uint256 excess = msg.value - spent;
            (bool ok, ) = payable(msg.sender).call{value: excess}("");
            if (!ok) revert RefundFailed();
            emit ExcessRefunded(msg.sender, excess);
        }
    }

    // ---------------------------------------------------------------
    // Anti-spam internals
    // ---------------------------------------------------------------

    function _enforceAntiSpam(string calldata symbol) internal {
        if (msg.sender.balance < minWalletBalance) revert InsufficientWalletBalance();

        uint256 nextAvailable = lastLaunchAt[msg.sender] + launchCooldown;
        if (block.timestamp < nextAvailable) revert CooldownActive(nextAvailable);
        lastLaunchAt[msg.sender] = block.timestamp;

        _validateTicker(symbol);

        bytes32 tickerHash = keccak256(bytes(_toLower(symbol)));
        if (tickerTaken[tickerHash]) revert TickerTaken();
        tickerTaken[tickerHash] = true;
        tickerOwner[tickerHash] = msg.sender;
    }

    // Fix M1: only ASCII letters (A-Z, a-z) and digits (0-9) are accepted,
    // length 1-12. Any byte outside that range is rejected — this includes
    // every multi-byte UTF-8 sequence, so Cyrillic/Greek/other homoglyphs,
    // zero-width spaces, RTL override characters, and emoji are all
    // rejected outright rather than relying on frontend-side detection.
    function _validateTicker(string calldata symbol) internal pure {
        bytes memory b = bytes(symbol);
        if (b.length == 0 || b.length > 12) revert InvalidTicker();
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 c = b[i];
            bool isDigit = c >= 0x30 && c <= 0x39;
            bool isUpper = c >= 0x41 && c <= 0x5A;
            bool isLower = c >= 0x61 && c <= 0x7A;
            if (!isDigit && !isUpper && !isLower) revert InvalidTicker();
        }
    }

    // Libère un ticker pour réutilisation. Réservé à l'admin, pensé pour les
    // tokens abandonnés/jamais tradés — ne touche à aucun fonds ni position
    // verrouillée. Le charset étant restreint à l'ASCII alphanumérique
    // (fix M1), aucun homoglyphe Unicode ne peut être enregistré : ce n'est
    // plus une question de normalisation mais de rejet strict à la source.
    function releaseTicker(string calldata symbol) external onlyOwner {
        bytes32 tickerHash = keccak256(bytes(_toLower(symbol)));
        address previousOwner = tickerOwner[tickerHash];
        tickerTaken[tickerHash] = false;
        delete tickerOwner[tickerHash];
        emit TickerReleased(symbol, previousOwner);
    }

    function _toLower(string calldata s) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        for (uint256 i = 0; i < b.length; i++) {
            if (b[i] >= 0x41 && b[i] <= 0x5A) b[i] = bytes1(uint8(b[i]) + 32);
        }
        return string(b);
    }

    function _initialSqrtPrice(address token0, address projectToken) internal view returns (uint160) {
        return token0 == projectToken
            ? TickMath.getSqrtRatioAtTick(TICK_LOWER_BELOW)
            : TickMath.getSqrtRatioAtTick(TICK_UPPER_ABOVE);
    }

    function _singleSidedRange(address token0, address projectToken)
        internal
        view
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
    // Admin controls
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

    function setFeeLockerPlatformRecipient(address newRecipient) external onlyOwner {
        feeLocker.setPlatformRecipient(newRecipient);
    }

    function transferFeeLockerOwnership(address newOwner) external onlyOwner {
        feeLocker.transferOwnership(newOwner);
    }

    function setStakingPoolTreasury(address token, address newTreasury) external onlyOwner {
        StakingPool(stakingPoolOf[token]).setTreasury(newTreasury);
    }

    function setStakingPoolTokenSplit(address token, uint16 stakerShareBps, uint16 bonusReserveBps) external onlyOwner {
        StakingPool(stakingPoolOf[token]).setTokenSplit(stakerShareBps, bonusReserveBps);
    }

    function transferStakingPoolOwnership(address token, address newOwner) external onlyOwner {
        StakingPool(stakingPoolOf[token]).transferOwnership(newOwner);
    }

    /// @notice Recalibrate the bonding curve's shape for tokens launched from now on.
    /// Pass the "below" pair (used when the project token lands as token0 in the
    /// pool); the "above" pair (used when it lands as token1) is mirrored
    /// automatically as its negation so the two sides can never drift out of
    /// symmetry. Has no effect on tokens already launched — their Uniswap
    /// positions were minted with the bounds active at the time and are immutable.
    function setBondingCurveTicks(int24 newTickLowerBelow, int24 newTickUpperBelow) external onlyOwner {
        if (newTickLowerBelow >= newTickUpperBelow) revert InvalidTickBounds();
        if (newTickLowerBelow % TICK_SPACING != 0 || newTickUpperBelow % TICK_SPACING != 0) {
            revert InvalidTickBounds();
        }
        if (newTickLowerBelow <= TickMath.MIN_TICK || newTickUpperBelow >= TickMath.MAX_TICK) {
            revert InvalidTickBounds();
        }

        TICK_LOWER_BELOW = newTickLowerBelow;
        TICK_UPPER_BELOW = newTickUpperBelow;
        TICK_LOWER_ABOVE = -newTickUpperBelow;
        TICK_UPPER_ABOVE = -newTickLowerBelow;

        emit BondingCurveTicksUpdated(TICK_LOWER_BELOW, TICK_UPPER_BELOW, TICK_LOWER_ABOVE, TICK_UPPER_ABOVE);
    }
}
