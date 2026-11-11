// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {IIgnitionXHook, PoolConfig, Dest} from "./interfaces/IIgnitionXHook.sol";
import {IIgnitionXEscrow, IRewardReceiver} from "./interfaces/IIgnitionXEscrow.sol";
import {
    ITokenDeployerV2, LaunchParams, PairConfig, TokenInfo
} from "./interfaces/ILaunchFactoryV2.sol";
import {IUniswapV3PoolOracle, IUniswapV3Factory} from "./interfaces/IUniswapV3PoolOracle.sol";
import {StakingPoolV2} from "./StakingPoolV2.sol";
import {CreatorVaultV2} from "./CreatorVaultV2.sol";

/// @dev The few views of other Ignition X contracts the factory reads that are not in their interfaces.
interface IFeeEscrowWiring {
    function hook() external view returns (address);
    function poolManager() external view returns (address);
}

interface IHookWiring {
    function poolManager() external view returns (address);
    function routerAllowed(address router) external view returns (bool);
}

interface IReceiverWiring {
    function factory() external view returns (address);
}

/// @dev The V1 LaunchFactory's views the ticker reservation reads. Every V1 generation has
///      `tickerTaken`; `previousFactory` exists only from the generation that introduced it.
interface IV1Factory {
    function tickerTaken(bytes32 tickerHash) external view returns (bool);
    function previousFactory() external view returns (address);
}

interface IBurnable {
    function burn(uint256 amount) external;
}

/// @title LaunchFactoryV2
/// @notice Launches an Ignition X V2 token in one transaction: it takes the creation fee, deploys the token
///         (the whole supply to this contract), clones the launch's staking pool (and creator vault, if a
///         destination is the creator), registers the pool with the hook, initialises it, seeds the whole
///         supply as one single-sided position the hook will never let anyone remove, and makes the
///         creator's optional first buy, the one buy the snipe tax exempts.
/// @dev The owner can only allowlist or disable pair tokens (and name each one's reference price pool),
///      for new launches only. Nothing the owner does reaches an existing pool. The creation fee and the
///      native range are fixed at deployment (per chain: they are amounts of the chain's native currency) and
///      the range arithmetic is constant.
/// @dev `hook()` (the public getter below) is IIgnitionXFactory's `hook()`: IgnitionXHook checks it when it is
///      wired. The interface is not inherited only because the getter returns the typed IIgnitionXHook.
contract LaunchFactoryV2 is IUnlockCallback, Ownable2Step, ReentrancyGuardTransient {
    using PoolIdLibrary for PoolKey;
    using SafeERC20 for IERC20;

    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether;
    /// @notice Fixed at deployment: every launch pays exactly this, in the chain's native currency, to the
    ///         escrow's fee wallet. 0.0005 ether on Robinhood Chain; set per chain so it is the same money.
    uint256 public immutable CREATION_FEE;
    uint256 public constant MAX_CREATOR_TAX_BPS = 300;
    uint256 public constant MAX_WHITELIST = 10;
    /// @notice The longest a launch may ask the site to keep it out of its lists (see LaunchParams).
    uint16 public constant MAX_STEALTH_MINUTES = 60;
    /// @notice V1's anti-spam rule, kept as a constant: the owner has no power over launches beyond the
    ///         pair list.
    uint256 public constant LAUNCH_COOLDOWN = 1 hours;
    /// @notice Every pair's range is V1's width (brief §5): only its position moves with the pair's price
    ///         and decimals, so the curve has the same shape on every pair.
    int24 public constant RANGE_WIDTH = 160_800;
    /// @notice The native range, for the launched token as currency1 (the native currency is always
    ///         currency0). Every other pair's range is this one shifted by the pair's price in the native
    ///         currency, so every launch starts at the same native value and is fully bought at the same
    ///         native value, whatever it is paired with. Fixed at deployment, per chain: on Robinhood Chain it
    ///         is V1's ETH range [46_000, 206_800] (about 1.045 ETH fully diluted at the start); on a chain
    ///         whose native is worth less it is shifted down so a launch starts at the same money. The names
    ///         keep "ETH" so the ABI the site and the indexer read is the same on every chain.
    int24 public immutable ETH_TICK_LOWER;
    int24 public immutable ETH_TICK_UPPER;
    /// @notice The window, in seconds, of the mean price read from a pair's reference pool. A mean rather
    ///         than the spot price, so that one trade (or one block) in the reference pool cannot move
    ///         where a launch starts.
    uint32 public constant TWAP_WINDOW = 1800;
    /// @notice How many V1 factory generations the ticker reservation follows through `previousFactory`.
    uint256 public constant MAX_V1_HOPS = 8;

    IPoolManager public immutable poolManager;
    IIgnitionXHook public immutable hook;
    address public immutable escrow;
    ITokenDeployerV2 public immutable tokenDeployer;
    /// @notice Deployed by the constructor with this factory and the escrow as immutables, which is what
    ///         breaks the factory <-> implementation address cycle.
    address public immutable stakingPoolImplementation;
    address public immutable creatorVaultImplementation;
    /// @notice The newest V1 LaunchFactory (zero on a chain without V1). Its tickers, and those of every
    ///         generation before it, are reserved: a V2 launch cannot reuse them.
    address public immutable v1Factory;
    /// @notice The chain's wrapped native token. Every non-native pair is priced against it, through a
    ///         reference pool whose other token is the pair.
    address public immutable weth;
    /// @notice The chain's Uniswap V3 factory. A pair's reference pool must be the pool this factory
    ///         deployed for {pair, WETH} at that pool's fee tier, so only a genuine V3 pool, running V3's
    ///         own oracle code, can ever price a launch.
    address public immutable v3Factory;

    mapping(Currency pair => PairConfig) private _pairs;
    mapping(address creator => uint256) public lastLaunchAt;
    /// @notice keccak256 of the lower-cased ticker => who launched it. Tickers are never released.
    mapping(bytes32 tickerHash => address) public tickerOwner;

    /// @dev What the unlock callback needs for the seed and the first buy.
    struct Launch {
        PoolKey key;
        bool tokenIsCurrency0;
        int24 tickLower;
        int24 tickUpper;
        uint256 firstBuy;
        uint256 minOut;
        address creator;
    }

    error ZeroAddress();
    error BadWiring();
    error NotPoolManager();
    error PairNotEnabled();
    error InvalidPairConfig();
    error CreatorTaxTooHigh();
    error StealthTooLong();
    error WhitelistTooLong();
    error InvalidWhitelistEntry(address entry);
    error DuplicateWhitelistEntry(address entry);
    error CooldownActive(uint256 availableAt);
    error InvalidTicker();
    error TickerTaken();
    error WrongValue();
    error MinOutWithoutFirstBuy();
    error V1LookupOutOfGas();
    error FeeTransferFailed();
    error NotSingleSided();
    error FirstBuyNotFilled();
    error InsufficientOutput(uint256 out, uint256 minOut);
    error RenounceDisabled();
    error OracleUnavailable();
    error OracleTooThin();
    error PriceOutOfRange();
    error InvalidNativeSettings();

    event TokenLaunchedV2(
        PoolId indexed id,
        address indexed token,
        address indexed creator,
        Currency pair,
        uint16 creatorTaxBps,
        Dest baseDest,
        Dest taxDest,
        uint16 stealthMinutes,
        address stakingPool,
        address creatorVault,
        address[] whitelist,
        uint256 firstBuyAmount,
        uint256 firstBuyTokensOut,
        int24 tickLower,
        int24 tickUpper,
        int24 meanTick
    );
    event PairSet(Currency indexed pair, PairConfig cfg);

    /// @dev Deploy order: hook (mined CREATE2) -> escrow -> token deployer -> this factory ->
    ///      tokenDeployer.setFactory(this) -> hook.initialize(this, escrow). The escrow and hook must
    ///      already agree with each other and on the PoolManager.
    constructor(
        IPoolManager manager,
        IIgnitionXHook hook_,
        address escrow_,
        ITokenDeployerV2 tokenDeployer_,
        address weth_,
        address v3Factory_,
        address v1Factory_,
        address owner_,
        uint256 creationFee_,
        int24 nativeTickLower_
    ) Ownable(owner_) {
        if (
            address(manager) == address(0) || address(hook_) == address(0) || escrow_ == address(0)
                || address(tokenDeployer_) == address(0) || weth_ == address(0) || v3Factory_ == address(0)
        ) revert ZeroAddress();
        if (
            IFeeEscrowWiring(escrow_).hook() != address(hook_) || IFeeEscrowWiring(escrow_).poolManager() != address(manager)
                || IHookWiring(address(hook_)).poolManager() != address(manager)
        ) revert BadWiring();
        // The native range: a whole range width inside the PoolManager's ticks, its lower tick on the native
        // pair's tick spacing (200, which divides RANGE_WIDTH). A creation fee of zero would make launches free
        // spam; the cooldown alone is per creator.
        int256 nativeUpper = int256(nativeTickLower_) + RANGE_WIDTH;
        if (
            creationFee_ == 0 || nativeTickLower_ % 200 != 0 || nativeTickLower_ <= TickMath.MIN_TICK
                || nativeUpper >= TickMath.MAX_TICK
        ) revert InvalidNativeSettings();
        CREATION_FEE = creationFee_;
        ETH_TICK_LOWER = nativeTickLower_;
        ETH_TICK_UPPER = int24(nativeUpper);
        poolManager = manager;
        hook = hook_;
        escrow = escrow_;
        tokenDeployer = tokenDeployer_;
        weth = weth_;
        v3Factory = v3Factory_;
        v1Factory = v1Factory_;
        // `new` only here: the implementations' creation code is part of this constructor, not of the
        // factory's runtime code.
        stakingPoolImplementation = address(new StakingPoolV2(address(this), escrow_));
        creatorVaultImplementation = address(new CreatorVaultV2(address(this), escrow_));
    }

    // ---------------------------------------------------------------------------------------------
    // Launch
    // ---------------------------------------------------------------------------------------------

    /// @notice Launch a token against an allowlisted pair. `msg.value` must be exactly CREATION_FEE,
    ///         plus `firstBuyAmount` when the pair is native ETH; an ERC-20 first buy is pulled from the
    ///         caller, who must have approved this contract.
    /// @dev The contracts cannot be changed later, so `TokenLaunchedV2` carries everything the site shows
    ///      about a launch's exemptions: the whitelist (also emitted by the hook as `WhitelistSet`, the
    ///      canonical record) and the creator's snipe-exempt first buy, in and out. It also carries the
    ///      range the launch was given: `tickLower` and `tickUpper` are the seeded position's ticks as the
    ///      PoolManager stores them (so mirrored when the token is currency0: the pool starts at
    ///      `tickUpper` when the token is currency1 and at `tickLower` when it is currency0), and
    ///      `meanTick` is the reference pool's 30-minute mean tick in that pool's own token order (0 for
    ///      native ETH), from which the site converts the start and the fully-bought price into ETH. The
    ///      three were appended after the earlier fields, which keep their positions. The pool's tick
    ///      spacing and start price are also in the PoolManager's `Initialize` event in the same
    ///      transaction, and in `hook.poolKey(id)` and the pool's slot0.
    function createToken(LaunchParams calldata p) external payable nonReentrant returns (address token, PoolId id) {
        PairConfig memory pc = _pairs[p.pair];
        if (!pc.enabled) revert PairNotEnabled();
        // Priced first, so a launch the reference pool cannot price fails before anything is pulled or
        // deployed. The oracle reads are view calls (STATICCALL), so they cannot re-enter.
        (int24 lower, int24 upper, int24 meanTick) = _range(p.pair, pc);
        if (p.creatorTaxBps > MAX_CREATOR_TAX_BPS) revert CreatorTaxTooHigh();
        if (p.stealthMinutes > MAX_STEALTH_MINUTES) revert StealthTooLong();
        // A minimum output with nothing to buy is a mistake in the caller, not a launch to make silently.
        if (p.minTokensOut != 0 && p.firstBuyAmount == 0) revert MinOutWithoutFirstBuy();
        _checkWhitelist(p.whitelist);
        bytes32 tickerHash = _enforceAntiSpam(p.symbol);

        bool native = p.pair.isAddressZero();
        // Exact, so there is never anything to refund.
        if (msg.value != CREATION_FEE + (native ? p.firstBuyAmount : 0)) revert WrongValue();
        // Pulled before anything else happens, from the caller only (never from inside the callback).
        if (!native && p.firstBuyAmount > 0) {
            IERC20(Currency.unwrap(p.pair)).safeTransferFrom(msg.sender, address(this), p.firstBuyAmount);
        }

        token = _deployToken(p, tickerHash);
        // Native ETH is the zero address, so it always sorts first and the token is currency1.
        bool tokenIsCurrency0 = !native && token < Currency.unwrap(p.pair);
        PoolKey memory key = PoolKey({
            currency0: tokenIsCurrency0 ? Currency.wrap(token) : p.pair,
            currency1: tokenIsCurrency0 ? p.pair : Currency.wrap(token),
            fee: 0,
            tickSpacing: pc.tickSpacing,
            hooks: IHooks(address(hook))
        });
        id = key.toId();

        (address stakingPool, address creatorVault) = _deployReceivers(token, p, id);
        hook.registerPool(
            key,
            PoolConfig({
                tokenIsCurrency0: tokenIsCurrency0,
                launchTs: uint40(block.timestamp),
                creatorTaxBps: p.creatorTaxBps,
                baseDest: p.baseDest,
                taxDest: p.taxDest,
                ctoDone: false,
                creator: msg.sender,
                stakingPool: stakingPool,
                creatorVault: creatorVault
            }),
            p.whitelist
        );

        // The pool starts at the token's edge of the range, so the position holds the token only. The
        // range is computed for the token as currency1; when the token sorts first every price is
        // inverted, so the range is mirrored.
        (int24 tickLower, int24 tickUpper) = tokenIsCurrency0 ? (-upper, -lower) : (lower, upper);
        poolManager.initialize(key, TickMath.getSqrtPriceAtTick(tokenIsCurrency0 ? tickLower : tickUpper));
        if (p.firstBuyAmount > 0) hook.armLaunchBuy(id);
        uint256 firstBuyTokensOut = abi.decode(
            poolManager.unlock(
                abi.encode(Launch(key, tokenIsCurrency0, tickLower, tickUpper, p.firstBuyAmount, p.minTokensOut, msg.sender))
            ),
            (uint256)
        );

        // What the seed could not place (a few wei of rounding) is burned, so no supply is left outside
        // the pool and the creator's first buy.
        uint256 dust = IERC20(token).balanceOf(address(this));
        if (dust > 0) IBurnable(token).burn(dust);

        _payCreationFee();
        emit TokenLaunchedV2(
            id,
            token,
            msg.sender,
            p.pair,
            p.creatorTaxBps,
            p.baseDest,
            p.taxDest,
            p.stealthMinutes,
            stakingPool,
            creatorVault,
            p.whitelist,
            p.firstBuyAmount,
            firstBuyTokensOut,
            tickLower,
            tickUpper,
            meanTick
        );
    }

    /// @dev Reached only from this contract's own `unlock` in `createToken` (the PoolManager calls back
    ///      whoever unlocked it), so the data is always ours. Returns the creator's first-buy output.
    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        Launch memory l = abi.decode(raw, (Launch));
        (Currency token, Currency pair) =
            l.tokenIsCurrency0 ? (l.key.currency0, l.key.currency1) : (l.key.currency1, l.key.currency0);

        // The seed: one modifyLiquidity for the whole supply. The hook accepts exactly one add per pool,
        // from this contract, and no removal ever.
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(l.tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(l.tickUpper);
        uint128 liquidity = l.tokenIsCurrency0
            ? LiquidityAmounts.getLiquidityForAmount0(sqrtLower, sqrtUpper, TOTAL_SUPPLY)
            : LiquidityAmounts.getLiquidityForAmount1(sqrtLower, sqrtUpper, TOTAL_SUPPLY);
        // At extreme prices (a pair worth a vast number of wei per raw unit, with the token as
        // currency0) getLiquidityForAmount0's intermediate product rounds to zero. A zero delta would
        // reach the hook as a removal and fail as LiquidityLocked; name the real cause instead.
        if (liquidity == 0) revert PriceOutOfRange();
        (BalanceDelta seed,) = poolManager.modifyLiquidity(
            l.key,
            ModifyLiquidityParams({
                tickLower: l.tickLower,
                tickUpper: l.tickUpper,
                liquidityDelta: int256(uint256(liquidity)),
                salt: bytes32(0)
            }),
            ""
        );
        (int128 tokenDelta, int128 pairDelta) =
            l.tokenIsCurrency0 ? (seed.amount0(), seed.amount1()) : (seed.amount1(), seed.amount0());
        if (pairDelta != 0 || tokenDelta >= 0) revert NotSingleSided();
        _settle(token, uint256(-int256(tokenDelta)));

        uint256 out;
        if (l.firstBuy > 0) {
            // Exact-in with the extreme price limit, as the hook's full-fill rule expects: the hook
            // reverts the whole launch rather than let the buy stop part-way through the range.
            BalanceDelta d = poolManager.swap(
                l.key,
                SwapParams({
                    zeroForOne: !l.tokenIsCurrency0,
                    amountSpecified: -int256(l.firstBuy),
                    sqrtPriceLimitX96: l.tokenIsCurrency0 ? TickMath.MAX_SQRT_PRICE - 1 : TickMath.MIN_SQRT_PRICE + 1
                }),
                ""
            );
            (int128 tokenOut, int128 pairIn) = l.tokenIsCurrency0 ? (d.amount0(), d.amount1()) : (d.amount1(), d.amount0());
            // Spending exactly the first buy leaves nothing in this contract (a buy too small to pay any
            // fee is not covered by the hook's full-fill rule, so it is checked here too).
            if (int256(pairIn) != -int256(l.firstBuy) || tokenOut <= 0) revert FirstBuyNotFilled();
            out = uint256(int256(tokenOut));
            if (out < l.minOut) revert InsufficientOutput(out, l.minOut);
            _settle(pair, l.firstBuy);
            poolManager.take(token, l.creator, out);
        }
        return abi.encode(out);
    }

    // ---------------------------------------------------------------------------------------------
    // Owner
    // ---------------------------------------------------------------------------------------------

    /// @notice Allowlist a pair token, point it at another reference pool, or disable it
    ///         (`enabled = false`). This only affects launches made afterwards: a pool's range and tick
    ///         spacing are fixed at its launch.
    /// @dev An enabled entry must be one a launch can use: a tick spacing the PoolManager accepts that
    ///      divides V1's width (so the upper tick lands on the spacing along with the floored lower one),
    ///      and the token's real decimals. Native ETH takes the constant ETH range, so it has no oracle
    ///      and its spacing must also divide ETH_TICK_LOWER. Every other pair needs a reference pool whose
    ///      two tokens are exactly the pair and WETH in either order and which the chain's Uniswap V3
    ///      factory returns for those tokens and the pool's own fee tier, so that a contract merely
    ///      answering with the right tokens (and any prices it likes) is refused; and a non-zero minimum
    ///      liquidity, since a minimum of zero would trust a drained pool. Whether the pool can price a
    ///      launch is checked at each launch rather than here, because its history and liquidity change
    ///      over time. Never allowlist a fee-on-transfer or rebasing token: V4 settles by balance
    ///      difference.
    function setPair(Currency pair, PairConfig calldata cfg) external onlyOwner {
        if (cfg.enabled) {
            if (
                cfg.tickSpacing < TickMath.MIN_TICK_SPACING || cfg.tickSpacing > TickMath.MAX_TICK_SPACING
                    || RANGE_WIDTH % cfg.tickSpacing != 0
            ) revert InvalidPairConfig();
            if (pair.isAddressZero()) {
                if (
                    cfg.decimals != 18 || cfg.oraclePool != address(0) || cfg.minOracleLiquidity != 0
                        || ETH_TICK_LOWER % cfg.tickSpacing != 0
                ) revert InvalidPairConfig();
            } else {
                address token = Currency.unwrap(pair);
                // Checked before any call to it, so a pool address without code is refused by name
                // rather than by a failed return-data decode.
                if (cfg.oraclePool.code.length == 0 || cfg.minOracleLiquidity == 0) revert InvalidPairConfig();
                if (IERC20Metadata(token).decimals() != cfg.decimals) revert InvalidPairConfig();
                IUniswapV3PoolOracle oracle = IUniswapV3PoolOracle(cfg.oraclePool);
                (address t0, address t1) = (oracle.token0(), oracle.token1());
                if (!((t0 == token && t1 == weth) || (t0 == weth && t1 == token))) revert InvalidPairConfig();
                if (IUniswapV3Factory(v3Factory).getPool(t0, t1, oracle.fee()) != cfg.oraclePool) {
                    revert InvalidPairConfig();
                }
            }
        }
        _pairs[pair] = cfg;
        emit PairSet(pair, cfg);
    }

    /// @notice Disabled: without an owner no pair could ever be added or disabled again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // ---------------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------------

    /// @notice The fixed creation fee, for the site to read.
    function creationFee() external view returns (uint256) {
        return CREATION_FEE;
    }

    function pairConfig(Currency pair) external view returns (PairConfig memory) {
        return _pairs[pair];
    }

    /// @notice The range a launch against `pair` would get if it were made in this block, for the
    ///         launched token as currency1 (a launch whose token sorts first gets `[-tickUpper,
    ///         -tickLower]`), and the reference pool's 30-minute mean tick in that pool's own token order
    ///         (0 for native ETH). Reverts exactly as a launch would: PairNotEnabled, OracleUnavailable,
    ///         OracleTooThin or PriceOutOfRange.
    function previewRange(Currency pair) external view returns (int24 tickLower, int24 tickUpper, int24 meanTick) {
        PairConfig memory pc = _pairs[pair];
        if (!pc.enabled) revert PairNotEnabled();
        return _range(pair, pc);
    }

    /// @notice Whether a ticker is taken on V2 or on any V1 generation, ignoring case (the site checks
    ///         before a creator signs). Reverts InvalidTicker for a ticker that could never be launched.
    function isTickerTaken(string calldata symbol) external view returns (bool) {
        bytes32 h = _tickerHash(symbol);
        return tickerOwner[h] != address(0) || _takenOnV1(h);
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    /// @dev The hook re-checks all of this; checking here first gives the creator a clear error naming
    ///      the bad entry, and also catches duplicates, which the hook would silently accept. Every
    ///      entry must be a wallet: an address with no code, or an EIP-7702 delegated EOA (exactly the
    ///      23-byte designator 0xef0100 ++ delegate). A contract would exempt everyone who trades through
    ///      it, and so would an allowlisted router even where it has no code.
    function _checkWhitelist(address[] calldata whitelist) private view {
        uint256 n = whitelist.length;
        if (n > MAX_WHITELIST) revert WhitelistTooLong();
        for (uint256 i = 0; i < n; i++) {
            address w = whitelist[i];
            if (w == address(0) || !_isWallet(w) || IHookWiring(address(hook)).routerAllowed(w)) {
                revert InvalidWhitelistEntry(w);
            }
            for (uint256 j = 0; j < i; j++) {
                if (whitelist[j] == w) revert DuplicateWhitelistEntry(w);
            }
        }
    }

    function _isWallet(address a) private view returns (bool) {
        uint256 size = a.code.length;
        if (size == 0) return true;
        if (size != 23) return false;
        bytes memory c = a.code;
        return c[0] == 0xef && c[1] == 0x01 && c[2] == 0x00;
    }

    /// @dev V1's rules: one launch per creator per hour, and a ticker of 1-12 ASCII letters or digits
    ///      (so no homoglyphs, invisible characters or emoji) that no launch has used, ignoring case, on
    ///      V2 or on V1.
    function _enforceAntiSpam(string calldata symbol) private returns (bytes32 tickerHash) {
        uint256 availableAt = lastLaunchAt[msg.sender] + LAUNCH_COOLDOWN;
        if (block.timestamp < availableAt) revert CooldownActive(availableAt);
        lastLaunchAt[msg.sender] = block.timestamp;

        tickerHash = _tickerHash(symbol);
        if (tickerOwner[tickerHash] != address(0) || _takenOnV1(tickerHash)) revert TickerTaken();
        tickerOwner[tickerHash] = msg.sender;
    }

    /// @dev V1's `tickerTaken` only covers its own launches (each generation starts with an empty
    ///      mapping), so this walks the generations through `previousFactory`, newest first, up to
    ///      MAX_V1_HOPS. The hash is V1's exactly: keccak256 of the ticker with A-Z lower-cased, which
    ///      for the only tickers V2 accepts is what `_tickerHash` computes. Older generations have no
    ///      `previousFactory`; the walk stops there.
    function _takenOnV1(bytes32 tickerHash) private view returns (bool) {
        address f = v1Factory;
        for (uint256 i = 0; i < MAX_V1_HOPS && f != address(0); i++) {
            (bool found, uint256 word) = _v1Read(f, abi.encodeCall(IV1Factory.tickerTaken, (tickerHash)));
            if (found && word != 0) return true;
            (found, word) = _v1Read(f, abi.encodeCall(IV1Factory.previousFactory, ()));
            if (!found) break;
            f = address(uint160(word));
        }
        return false;
    }

    /// @dev A raw view call that tolerates only a genuinely missing function: no code at `target`, a
    ///      success with no return word (a fallback), or a revert with no data while gas was plentiful.
    ///      A revert with data is a function that exists and chose to revert, so it is bubbled up; an
    ///      empty revert that may have been out of gas reverts rather than be read as "not taken".
    function _v1Read(address target, bytes memory data) private view returns (bool found, uint256 word) {
        if (target.code.length == 0) return (false, 0);
        uint256 gasBefore = gasleft();
        (bool ok, bytes memory ret) = target.staticcall(data);
        if (ok) {
            if (ret.length < 32) return (false, 0);
            return (true, abi.decode(ret, (uint256)));
        }
        if (ret.length > 0) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        if (gasleft() <= gasBefore / 64) revert V1LookupOutOfGas();
        return (false, 0);
    }

    /// @dev The range for the launched token as currency1. The native currency gets the native range. Any
    ///      other pair gets the native range shifted by the pair's mean price in ETH: in raw units, the token
    ///      per pair-unit price that matches a given token per wei price is that price times the wei per
    ///      pair-unit price, which is log_1.0001 of the latter more ticks. A V3 pool's tick measures token1
    ///      per token0 in raw units, so the reference pool's mean tick is the wei per pair-unit tick when
    ///      the pair is its token0, and its negation when the pair is its token1. The lower tick is
    ///      floored to the spacing (toward negative infinity, so negative ticks floor the same way) and the
    ///      upper tick is a whole range width above it, so the start is within one spacing of an ETH
    ///      launch's start in ETH terms.
    function _range(Currency pair, PairConfig memory pc)
        private
        view
        returns (int24 tickLower, int24 tickUpper, int24 meanTick)
    {
        if (pair.isAddressZero()) return (ETH_TICK_LOWER, ETH_TICK_UPPER, 0);
        IUniswapV3PoolOracle oracle = IUniswapV3PoolOracle(pc.oraclePool);
        meanTick = _meanTick(oracle);
        // A thin pool's mean is cheap to hold away from the market for thirty minutes, so a launch is not
        // priced from one. `liquidity()` is the spot in-range liquidity, so a trade that pushes the
        // reference pool's price out of its dense range can make it read low for a block and refuse
        // launches on the pair in that block. That only delays a launch; it cannot move the price one
        // gets, which is the thirty-minute mean.
        if (oracle.liquidity() < pc.minOracleLiquidity) revert OracleTooThin();
        int256 shift = oracle.token0() == Currency.unwrap(pair) ? int256(meanTick) : -int256(meanTick);
        int256 lower = ETH_TICK_LOWER + shift;
        int256 rem = lower % pc.tickSpacing;
        if (rem < 0) rem += pc.tickSpacing;
        lower -= rem;
        int256 upper = lower + RANGE_WIDTH;
        // Strictly inside the PoolManager's range in both orientations: the pool is initialised at an
        // edge of the range, and MAX_TICK's price is not a valid start.
        if (lower <= TickMath.MIN_TICK || upper >= TickMath.MAX_TICK) revert PriceOutOfRange();
        return (int24(lower), int24(upper), meanTick);
    }

    /// @dev The arithmetic mean tick over the last TWAP_WINDOW seconds, rounded toward negative infinity
    ///      as Uniswap's OracleLibrary.consult does. Any failure of `observe` (a real pool reverts "OLD"
    ///      when its observations do not cover the window) becomes OracleUnavailable: there is no fallback
    ///      range, so a pair that cannot be priced cannot be launched against until it can be, or until
    ///      the owner points it at another pool. The mean is bounded to the tick range, which a real
    ///      pool's mean always is, so the narrowing to int24 can never wrap.
    ///
    ///      Only reverts of `observe` itself are caught. Return data that does not decode as two arrays
    ///      (and, in `_range`, a `liquidity()` or `token0()` answer that does not decode) reverts the
    ///      launch with the raw decoding failure instead of OracleUnavailable. That is deliberate rather
    ///      than handled with a low-level call and length checks: `setPair` only accepts the pool the
    ///      chain's Uniswap V3 factory deployed for the pair and WETH, whose answers are always well
    ///      formed, and either way the launch is refused.
    function _meanTick(IUniswapV3PoolOracle oracle) private view returns (int24) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = TWAP_WINDOW;
        try oracle.observe(secondsAgos) returns (int56[] memory cumulatives, uint160[] memory) {
            if (cumulatives.length != 2) revert OracleUnavailable();
            int256 window = int256(uint256(TWAP_WINDOW));
            int256 delta = int256(cumulatives[1]) - int256(cumulatives[0]);
            int256 mean = delta / window;
            if (delta < 0 && delta % window != 0) mean--;
            if (mean < TickMath.MIN_TICK || mean > TickMath.MAX_TICK) revert OracleUnavailable();
            return int24(mean);
        } catch {
            revert OracleUnavailable();
        }
    }

    /// @dev Validates the ticker and hashes its lower-case form.
    function _tickerHash(string calldata symbol) private pure returns (bytes32) {
        bytes memory b = bytes(symbol);
        if (b.length == 0 || b.length > 12) revert InvalidTicker();
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 c = b[i];
            bool isDigit = c >= 0x30 && c <= 0x39;
            bool isUpper = c >= 0x41 && c <= 0x5A;
            bool isLower = c >= 0x61 && c <= 0x7A;
            if (!isDigit && !isUpper && !isLower) revert InvalidTicker();
            if (isUpper) b[i] = bytes1(uint8(c) + 32);
        }
        return keccak256(b);
    }

    /// @dev The ticker hash is a salt that never repeats (tickers are never released), and only this
    ///      contract may use the token deployer, so the CREATE2 address is always fresh. The token's
    ///      `deployer` field is always the caller, whatever was passed, as in V1.
    function _deployToken(LaunchParams calldata p, bytes32 tickerHash) private returns (address) {
        TokenInfo memory info = p.info;
        info.deployer = msg.sender;
        return tokenDeployer.deployToken(p.name, p.symbol, info, tickerHash);
    }

    /// @dev Cloned and initialised in this transaction, so no clone is ever left uninitialised. Every
    ///      launch gets a staking pool (a CTO can always redirect to stakers); a vault only when a
    ///      destination is the creator. The staking pool is told its launch's pool id, which it names to
    ///      the escrow when it harvests before every change of stake.
    function _deployReceivers(address token, LaunchParams calldata p, PoolId id)
        private
        returns (address stakingPool, address creatorVault)
    {
        stakingPool = Clones.clone(stakingPoolImplementation);
        StakingPoolV2(stakingPool).initialize(token, p.pair, id);
        _checkReceiver(stakingPool);
        if (p.baseDest == Dest.Creator || p.taxDest == Dest.Creator) {
            creatorVault = Clones.clone(creatorVaultImplementation);
            CreatorVaultV2(creatorVault).initialize(msg.sender, p.pair);
            _checkReceiver(creatorVault);
        }
    }

    /// @dev A clone runs its implementation's code, immutables included, so this holds by construction;
    ///      it is asserted anyway because a receiver paid by the wrong escrow would never be paid.
    function _checkReceiver(address receiver) private view {
        if (IRewardReceiver(receiver).escrow() != escrow || IReceiverWiring(receiver).factory() != address(this)) {
            revert BadWiring();
        }
    }

    /// @dev Pay what this contract owes the PoolManager in `c`.
    function _settle(Currency c, uint256 amount) private {
        if (c.isAddressZero()) {
            poolManager.settle{value: amount}();
        } else {
            poolManager.sync(c);
            IERC20(Currency.unwrap(c)).safeTransfer(address(poolManager), amount);
            poolManager.settle();
        }
    }

    /// @dev Straight to the escrow's current fee wallet, in ETH. If it cannot be paid the launch reverts:
    ///      the fee is never kept here, so this contract never holds ETH between transactions.
    function _payCreationFee() private {
        (bool ok,) = IIgnitionXEscrow(escrow).feeWallet().call{value: CREATION_FEE}("");
        if (!ok) revert FeeTransferFailed();
    }
}
