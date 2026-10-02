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
/// @dev The owner can only allowlist or disable pair tokens, for new launches only. Nothing the owner
///      does reaches an existing pool. The creation fee is a constant.
/// @dev `hook()` (the public getter below) is IIgnitionXFactory's `hook()`: IgnitionXHook checks it when it is
///      wired. The interface is not inherited only because the getter returns the typed IIgnitionXHook.
contract LaunchFactoryV2 is IUnlockCallback, Ownable2Step, ReentrancyGuardTransient {
    using PoolIdLibrary for PoolKey;
    using SafeERC20 for IERC20;

    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether;
    /// @notice Fixed: every launch pays exactly this, in ETH, to the escrow's fee wallet.
    uint256 public constant CREATION_FEE = 0.0005 ether;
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
        uint256 firstBuyTokensOut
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
        address v1Factory_,
        address owner_
    ) Ownable(owner_) {
        if (
            address(manager) == address(0) || address(hook_) == address(0) || escrow_ == address(0)
                || address(tokenDeployer_) == address(0)
        ) revert ZeroAddress();
        if (
            IFeeEscrowWiring(escrow_).hook() != address(hook_) || IFeeEscrowWiring(escrow_).poolManager() != address(manager)
                || IHookWiring(address(hook_)).poolManager() != address(manager)
        ) revert BadWiring();
        poolManager = manager;
        hook = hook_;
        escrow = escrow_;
        tokenDeployer = tokenDeployer_;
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
    ///      canonical record) and the creator's snipe-exempt first buy, in and out. The pool's tick spacing
    ///      and start price are in the PoolManager's `Initialize` event in the same transaction, and in
    ///      `hook.poolKey(id)` and the pool's slot0.
    function createToken(LaunchParams calldata p) external payable nonReentrant returns (address token, PoolId id) {
        PairConfig memory pc = _pairs[p.pair];
        if (!pc.enabled) revert PairNotEnabled();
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

        (address stakingPool, address creatorVault) = _deployReceivers(token, p);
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

        // The pool starts at the token's edge of the range, so the position holds the token only.
        (int24 tickLower, int24 tickUpper) =
            tokenIsCurrency0 ? (-pc.tickUpper, -pc.tickLower) : (pc.tickLower, pc.tickUpper);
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
            firstBuyTokensOut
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

    /// @notice Allowlist a pair token, re-peg its range, or disable it (`enabled = false`). This only
    ///         affects launches made afterwards: a pool's range and tick spacing are fixed at its launch.
    /// @dev An enabled entry must describe a range the launch can actually use, in both orientations:
    ///      ticks on the spacing, V1's width, strictly inside the PoolManager's tick range (the pool is
    ///      initialised at an edge, and MAX_TICK's price is not a valid start), and the token's real
    ///      decimals, since the range is calibrated for them. Never allowlist a fee-on-transfer or
    ///      rebasing token: V4 settles by balance difference.
    function setPair(Currency pair, PairConfig calldata cfg) external onlyOwner {
        if (cfg.enabled) {
            if (
                cfg.tickSpacing < TickMath.MIN_TICK_SPACING || cfg.tickSpacing > TickMath.MAX_TICK_SPACING
                    || cfg.tickLower % cfg.tickSpacing != 0 || cfg.tickUpper % cfg.tickSpacing != 0
                    || int256(cfg.tickUpper) - cfg.tickLower != RANGE_WIDTH || cfg.tickLower <= TickMath.MIN_TICK
                    || cfg.tickUpper >= TickMath.MAX_TICK
            ) revert InvalidPairConfig();
            uint8 decimals = pair.isAddressZero() ? 18 : IERC20Metadata(Currency.unwrap(pair)).decimals();
            if (decimals != cfg.decimals) revert InvalidPairConfig();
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
    function creationFee() external pure returns (uint256) {
        return CREATION_FEE;
    }

    function pairConfig(Currency pair) external view returns (PairConfig memory) {
        return _pairs[pair];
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
    ///      destination is the creator.
    function _deployReceivers(address token, LaunchParams calldata p)
        private
        returns (address stakingPool, address creatorVault)
    {
        stakingPool = Clones.clone(stakingPoolImplementation);
        StakingPoolV2(stakingPool).initialize(token, p.pair);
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
