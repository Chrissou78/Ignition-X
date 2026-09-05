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
import {CreatorFeeVault} from "./CreatorFeeVault.sol";
import {IWETH9} from "./interfaces/IWETH9.sol";
import {IUniswapV3Factory} from "./interfaces/IUniswapV3Factory.sol";
import {IUniswapV3Pool} from "./interfaces/IUniswapV3Pool.sol";
import {INonfungiblePositionManager} from "./interfaces/INonfungiblePositionManager.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {TickMath} from "./libraries/TickMath.sol";

interface ILaunchFactoryLegacy {
    function stakingPoolOf(address token) external view returns (address);
}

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
    // Private, with an explicit getter below that falls back to the previous
    // factory. A factory redeploy otherwise starts with an EMPTY mapping, and
    // the frontend reads stakingPoolOf off chain.factoryAddress in three
    // places (StakingPanel, ClaimFeesPanel, the calculator) — every existing
    // token would report "no staking pool" the moment the config moved.
    mapping(address => address) private _stakingPoolOf; // project token -> its StakingPool
    /// Launches that chose creator fees instead: project token -> CreatorFeeVault.
    /// Kept separate from _stakingPoolOf precisely so stakingPoolOf() stays
    /// zero for them — StakingPanel already renders "no staking pool" correctly
    /// off that, so a creator-fee launch degrades sanely with no UI change.
    mapping(address => address) public creatorFeeVaultOf;
    /// The factory this one supersedes, read only for the fallback above.
    ILaunchFactoryLegacy public immutable previousFactory;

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
    /// Emitted alongside TokenLaunched rather than widening it: changing that
    /// event's shape would change its topic0 and force the indexer's existing
    /// section to be rewritten for a field it does not need yet.
    event LaunchRewardMode(uint256 indexed positionId, address indexed token, bool creatorFees, address rewardTarget);
    event PositionRewardTargetChanged(uint256 indexed positionId, address newTarget);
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
    error PositionIdInUse(uint256 positionId);

    constructor(
        address _uniswapFactory,
        address _positionManager,
        address _weth,
        address _admin,
        address _platformRecipient,
        address _swapRouter,
        address _stakingPoolFactory,
        address _existingFeeLocker,
        address _previousFactory,
        /// First position id this factory will hand out.
        ///
        /// MUST clear every id already used in an ADOPTED locker. Position ids
        /// are keys into FeeLocker's own mapping, and registerPosition writes
        /// blindly: starting from zero against a locker that already holds
        /// position 0 does not fail, it OVERWRITES it — repointing a live
        /// launch's LP NFT and reward target at the new token and zeroing its
        /// lifetime counters. Every previous redeploy built its own locker, so
        /// ids always started clean and this could not arise; adopting one is
        /// what makes it possible. Pass the outgoing factory's nextPositionId.
        uint256 _startPositionId
    ) Ownable(_admin) {
        if (_stakingPoolFactory == address(0)) revert ZeroAddress();

        uniswapFactory = IUniswapV3Factory(_uniswapFactory);
        positionManager = INonfungiblePositionManager(_positionManager);
        weth = IWETH9(_weth);
        swapRouter = ISwapRouter02(_swapRouter);
        // ADOPT the existing FeeLocker rather than deploying a fresh one.
        //
        // This used to be an unconditional `new FeeLocker(...)`, which made
        // every factory redeploy a clean break: the new locker held no
        // positions, and chain.feeLockerAddress moving meant getPositionStats
        // and the accrued-fee read stopped resolving for every token launched
        // before the cutover. Passing the live locker in and transferring its
        // ownership across (the outgoing factory's transferFeeLockerOwnership)
        // keeps existing positions, their lifetime totals and their staking
        // pools working untouched.
        //
        // Zero still deploys a new one, which is what a chain with no prior
        // deployment wants.
        feeLocker = _existingFeeLocker == address(0)
            ? new FeeLocker(_positionManager, _platformRecipient, address(this))
            : FeeLocker(_existingFeeLocker);
        stakingPoolFactory = StakingPoolFactory(_stakingPoolFactory);
        previousFactory = ILaunchFactoryLegacy(_previousFactory);
        nextPositionId = _startPositionId;
    }

    /// Same signature the auto-generated getter had, so nothing reading this
    /// contract needs to change. Falls through to the superseded factory for
    /// tokens launched before this one existed.
    function stakingPoolOf(address token) public view returns (address pool_) {
        pool_ = _stakingPoolOf[token];
        if (pool_ == address(0) && address(previousFactory) != address(0)) {
            try previousFactory.stakingPoolOf(token) returns (address legacy) {
                pool_ = legacy;
            } catch {}
        }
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
        LauncherTypes.TokenInfo calldata info,
        /// false: LP fees fund a StakingPool (burn + staker rewards, the
        /// original behaviour). true: they accrue to the creator in a
        /// CreatorFeeVault, claimed manually, the platform taking
        /// claimFeeBps on claim. Fixed at launch; the owner can repoint a
        /// position afterwards via setPositionRewardTarget.
        bool creatorFees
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

        // Deploy this launch's reward target and wire it to FeeLocker. Both
        // branches satisfy the same notifyReward(uint256,uint256) interface
        // FeeLocker calls, which is the whole reason the choice is possible
        // without FeeLocker knowing either type exists.
        //
        // Note what the creator actually receives in the second branch: the
        // STAKING SHARE, not the fees. FeeLocker's splits run first and are
        // unchanged — 50% of the token side burns, 50% of the WETH side goes
        // to the platform — and the vault takes its claim fee from what is
        // left. The UI must say so; "creator fees" reads as 100% of LP fees.
        address rewardTarget;
        if (creatorFees) {
            rewardTarget = stakingPoolFactory.deployCreatorVault(
                token, address(weth), pool, msg.sender, feeLocker.platformRecipient(), address(this)
            );
            CreatorFeeVault(rewardTarget).initialize(address(feeLocker), positionId);
            creatorFeeVaultOf[token] = rewardTarget;
        } else {
            rewardTarget = stakingPoolFactory.deploy(
                token, address(weth), pool, feeLocker.platformRecipient(), address(this)
            );
            StakingPool(rewardTarget).initialize(address(feeLocker), positionId);
            _stakingPoolOf[token] = rewardTarget;
        }

        // Never write over an id the locker is already using. The start id
        // above is meant to prevent this, but that is a number a human passes
        // at deploy time and getting it wrong would otherwise corrupt a live
        // position with no error. Reverting costs one SLOAD per launch.
        (, , , , bool alreadyUsed, , , , , , ) = feeLocker.positions(positionId);
        if (alreadyUsed) revert PositionIdInUse(positionId);

        feeLocker.registerPosition(positionId, nftTokenId, token, address(weth), rewardTarget);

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

        emit TokenLaunched(positionId, token, msg.sender, name, symbol, nftTokenId, pool, rewardTarget);
        emit LaunchRewardMode(positionId, token, creatorFees, rewardTarget);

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

    /// @notice The second half of a FeeLocker handover, called on the INCOMING
    ///         factory after the outgoing one has offered ownership.
    ///
    /// FeeLocker is Ownable2Step, so transferFeeLockerOwnership below only sets
    /// pendingOwner — the transfer does not complete until the recipient
    /// accepts. Without this function a factory could be offered the locker and
    /// have no way to take it: the outgoing factory would still own it, the
    /// incoming one could not registerPosition, and NEITHER could launch until
    /// a further redeploy added exactly this. Found on testnet, before it could
    /// be found on mainnet.
    function acceptFeeLockerOwnership() external onlyOwner {
        feeLocker.acceptOwnership();
    }

    function transferFeeLockerOwnership(address newOwner) external onlyOwner {
        feeLocker.transferOwnership(newOwner);
    }

    function setStakingPoolTreasury(address token, address newTreasury) external onlyOwner {
        StakingPool(_stakingPoolOf[token]).setTreasury(newTreasury);
    }

    function setStakingPoolTokenSplit(address token, uint16 stakerShareBps, uint16 bonusReserveBps) external onlyOwner {
        StakingPool(_stakingPoolOf[token]).setTokenSplit(stakerShareBps, bonusReserveBps);
    }

    /// @notice Repoints a live position at a different reward target — the
    ///         staking/creator toggle in the admin console.
    ///
    /// Only this contract can do it: FeeLocker.setStakingPool is onlyOwner and
    /// FeeLocker's owner is the factory, so without this passthrough there is
    /// no path to it from any wallet at all.
    ///
    /// Takes an address rather than a bool deliberately. The target must
    /// already exist and be initialized against THIS positionId — use
    /// deployRewardTargetFor first when switching a launch to a mode it was
    /// not created with — and naming it explicitly makes the caller confirm
    /// which contract they mean instead of trusting a mapping to hold it.
    function setPositionRewardTarget(uint256 positionId, address newTarget) external onlyOwner {
        feeLocker.setStakingPool(positionId, newTarget);
        emit PositionRewardTargetChanged(positionId, newTarget);
    }

    /// @notice Deploys the missing half of the pair for an existing launch so
    ///         setPositionRewardTarget has something to point at. Records it
    ///         in the mapping but does NOT repoint the position — that stays a
    ///         separate, explicit call, so deploying is never the same gesture
    ///         as diverting a live fee stream.
    function deployRewardTargetFor(
        address token,
        address pool,
        uint256 positionId,
        bool creatorFees,
        address creator
    ) external onlyOwner returns (address rewardTarget) {
        if (creatorFees) {
            if (creator == address(0)) revert ZeroAddress();
            rewardTarget = stakingPoolFactory.deployCreatorVault(
                token, address(weth), pool, creator, feeLocker.platformRecipient(), address(this)
            );
            CreatorFeeVault(rewardTarget).initialize(address(feeLocker), positionId);
            creatorFeeVaultOf[token] = rewardTarget;
        } else {
            rewardTarget = stakingPoolFactory.deploy(
                token, address(weth), pool, feeLocker.platformRecipient(), address(this)
            );
            StakingPool(rewardTarget).initialize(address(feeLocker), positionId);
            _stakingPoolOf[token] = rewardTarget;
        }
    }

    function setCreatorFeeVaultClaimFee(address token, uint16 newBps) external onlyOwner {
        CreatorFeeVault(creatorFeeVaultOf[token]).setClaimFee(newBps);
    }

    // The rest of this block exists because a StakingPool and a CreatorFeeVault
    // are both owned by THIS contract, so any onlyOwner function on them that
    // has no passthrough here is unreachable by anybody, forever. That is not a
    // theoretical gap: setPlatformRecipient below was missing, which would have
    // frozen the 5% claim fee destination for the life of every vault, and
    // rescueForeignToken was missing, which would have stranded any token
    // mistakenly sent to a staking pool permanently. Both were found by
    // listing every onlyOwner function against the passthroughs rather than by
    // noticing something break.

    /// Follows setFeeLockerPlatformRecipient — a vault bakes in the recipient
    /// that was current when it was deployed, so rotating the platform wallet
    /// needs this to reach vaults created before the rotation.
    function setCreatorFeeVaultPlatformRecipient(address token, address newRecipient) external onlyOwner {
        CreatorFeeVault(creatorFeeVaultOf[token]).setPlatformRecipient(newRecipient);
    }

    function transferCreatorFeeVaultOwnership(address token, address newOwner) external onlyOwner {
        CreatorFeeVault(creatorFeeVaultOf[token]).transferOwnership(newOwner);
    }

    /// Authorises another address to call notifyReward on a pool. Needed if a
    /// future FeeLocker ever has to feed pools this factory already deployed.
    function setStakingPoolFeeder(address token, address feeder, bool allowed) external onlyOwner {
        StakingPool(_stakingPoolOf[token]).setFeeder(feeder, allowed);
    }

    /// The escape hatch for tokens sent to a staking pool by mistake. The pool
    /// refuses to move its own staking token or WETH, so this cannot touch
    /// anything stakers are owed.
    function rescueFromStakingPool(address token, address foreignToken, address to, uint256 amount)
        external
        onlyOwner
    {
        StakingPool(_stakingPoolOf[token]).rescueForeignToken(foreignToken, to, amount);
    }

    function transferStakingPoolOwnership(address token, address newOwner) external onlyOwner {
        StakingPool(_stakingPoolOf[token]).transferOwnership(newOwner);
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
