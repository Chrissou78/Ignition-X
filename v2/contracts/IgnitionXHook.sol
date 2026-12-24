// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {BaseHook} from "@uniswap/v4-periphery/src/utils/BaseHook.sol";
import {IMsgSender} from "@uniswap/v4-periphery/src/interfaces/IMsgSender.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {IgnitionXFeeMath} from "./libraries/IgnitionXFeeMath.sol";
import {IIgnitionXHook, PoolConfig, Dest, Bucket} from "./interfaces/IIgnitionXHook.sol";
import {IIgnitionXEscrow} from "./interfaces/IIgnitionXEscrow.sol";
import {IIgnitionXFactory} from "./interfaces/ILaunchFactoryV2.sol";

/// @title IgnitionXHook
/// @notice The one Uniswap V4 hook shared by every Ignition X V2 launch. It is not upgradeable, so every
///         rule below is permanent:
///         - only the factory may create a pool with this hook, and only for a launch it registered;
///         - only the factory may add liquidity (the launch seed), and nobody, ever, may remove it;
///         - every swap pays 1% plus the launch's 0-3% creator tax, always in the pair token, on all
///           four swap shapes, and a swap that would only partly fill after a fee was taken reverts;
///         - for three seconds after launch, buys pay a stepped snipe tax (99%, 66%, 33%) in the
///           launched token, taken from what they receive;
///         - fees are never pushed anywhere during a swap: they are minted as ERC-6909 claims to the
///           escrow, and the hook only keeps the ledgers that say whose they are.
/// @dev Deployed through CREATE2 at an address whose low 14 bits are 0x2ACC (BaseHook checks this in
///      the constructor), then wired once to the factory and escrow (brief §4, option a).
contract IgnitionXHook is BaseHook, Ownable2Step, IIgnitionXHook {
    using PoolIdLibrary for PoolKey;
    using SafeCast for uint256;

    uint256 public constant BASE_FEE_BPS = IgnitionXFeeMath.BASE_FEE_BPS;
    uint256 public constant PLATFORM_SHARE_BPS = IgnitionXFeeMath.PLATFORM_SHARE_BPS;
    uint256 public constant DEST_SHARE_BPS = IgnitionXFeeMath.DEST_SHARE_BPS;
    uint256 public constant MAX_CREATOR_TAX_BPS = IgnitionXFeeMath.MAX_CREATOR_TAX_BPS;
    uint256 public constant MAX_WHITELIST = 10;

    /// @notice The two Universal Routers deployed on Robinhood Chain. Both return the account that
    ///         called `execute` from `msgSender()` (verified on a fork, brief §3.8), so they are
    ///         trusted to name the buyer from day one. The owner can disable either.
    address public constant UNIVERSAL_ROUTER = 0x8876789976dEcBfCbBbe364623C63652db8C0904;
    address public constant UNIVERSAL_ROUTER_2_1_2 = 0x204FAca1764B154221e35c0d20aBb3c525710498;

    /// @notice Gas forwarded to a router's `msgSender()`. A real router answers from storage in a few
    ///         thousand gas; the cap stops a gas-burning one from starving the rest of the swap.
    uint256 public constant ROUTER_CALL_GAS = 30_000;

    /// @notice Life cycle of a launch's single snipe-exempt factory buy.
    enum LaunchBuy {
        None,
        Armed,
        Consumed
    }

    /// @notice Per-pool mutable state, packed into one slot: the launch-buy life cycle and whether the
    ///         launch seed has been placed.
    struct PoolState {
        LaunchBuy launchBuy;
        bool seeded;
    }

    /// @notice The account allowed to wire the hook. It is a constructor argument rather than
    ///         `msg.sender` because the hook is deployed through a CREATE2 deployer contract.
    address public immutable deployer;

    address public factory;
    address public escrow;

    mapping(address router => bool) public routerAllowed;

    mapping(PoolId id => PoolState) private _state;

    mapping(PoolId id => PoolConfig) private _config;
    mapping(PoolId id => PoolKey) private _keys;
    mapping(PoolId id => mapping(address wallet => bool)) private _whitelist;
    mapping(PoolId id => mapping(Bucket b => uint256)) private _owed;
    mapping(Currency c => uint256) private _platformOwed;

    modifier onlyFactory() {
        if (msg.sender != factory) revert NotFactory();
        _;
    }

    modifier onlyEscrow() {
        if (msg.sender != escrow) revert NotEscrow();
        _;
    }

    constructor(IPoolManager manager, address deployer_) BaseHook(manager) Ownable(deployer_) {
        deployer = deployer_;
        routerAllowed[UNIVERSAL_ROUTER] = true;
        routerAllowed[UNIVERSAL_ROUTER_2_1_2] = true;
        emit RouterSet(UNIVERSAL_ROUTER, true);
        emit RouterSet(UNIVERSAL_ROUTER_2_1_2, true);
    }

    function getHookPermissions() public pure override returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: true,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: true,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: true,
            afterSwapReturnDelta: true,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    // ---------------------------------------------------------------------------------------------
    // Wiring and registration
    // ---------------------------------------------------------------------------------------------

    /// @inheritdoc IIgnitionXHook
    /// @dev Until this runs, `factory` is zero, so no pool can be initialised (beforeInitialize
    ///      reverts NotWired) and nothing else in the hook is reachable. The deploy script runs it
    ///      straight after deployment. The factory and escrow must differ, because a swap by the
    ///      escrow is fee-free and a factory swap must never be, and the factory must name this hook.
    function initialize(address factory_, address escrow_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0)) revert AlreadyWired();
        if (factory_ == address(0) || escrow_ == address(0)) revert ZeroAddress();
        if (
            factory_ == escrow_ || factory_ == address(this) || escrow_ == address(this)
                || factory_ == address(poolManager) || escrow_ == address(poolManager)
        ) revert BadWiring();
        // The factory builds every PoolKey with its own `hook`, so a factory that names another hook could
        // never launch a pool here; and its staking pools and vaults accept payouts only from its own
        // escrow, so a different escrow here would strand every fee. The calls are raw so that an account
        // without these getters (an EOA, a wrong contract) is refused with BadWiring, not an opaque revert.
        if (!_names(factory_, IIgnitionXFactory.hook.selector, address(this))) revert BadWiring();
        if (!_names(factory_, IIgnitionXFactory.escrow.selector, escrow_)) revert BadWiring();
        factory = factory_;
        escrow = escrow_;
        emit Wired(factory_, escrow_);
    }

    /// @inheritdoc IIgnitionXHook
    /// @dev The key is stored so the escrow (and anyone else) can recover a pool's currencies from
    ///      its id. Registration is what makes a pool initialisable, so every pool that can ever
    ///      swap has a config: no swap path reads an unregistered pool.
    function registerPool(PoolKey calldata key, PoolConfig calldata cfg, address[] calldata whitelist)
        external
        onlyFactory
    {
        if (address(key.hooks) != address(this) || key.fee != 0) revert BadPoolKey();
        PoolId id = key.toId();
        if (_isRegistered(id)) revert AlreadyRegistered();
        if (cfg.creatorTaxBps > MAX_CREATOR_TAX_BPS) revert CreatorTaxTooHigh();
        if (whitelist.length > MAX_WHITELIST) revert WhitelistTooLong();
        // A launch starts with its own destinations; only `cto` may later set ctoDone.
        if (cfg.ctoDone) revert InvalidConfig();
        // Native ETH is the zero address and always sorts first, so it can only ever be the pair.
        if (cfg.tokenIsCurrency0 && key.currency0.isAddressZero()) revert BadTokenSide();
        // Every launch has a staking pool, whatever its destinations: `cto` can redirect both of them
        // to stakers at any time, so there must always be stakers to redirect to. A Creator destination
        // also needs the creator's vault; Burn needs no address.
        if (cfg.stakingPool == address(0)) revert MissingDestination();
        if ((cfg.baseDest == Dest.Creator || cfg.taxDest == Dest.Creator) && cfg.creatorVault == address(0)) {
            revert MissingDestination();
        }
        // The snipe window is measured from launchTs, so it must be the launch transaction's own time:
        // a past value would skip the window and a future one would stretch it.
        if (cfg.launchTs != block.timestamp) revert BadLaunchTs();

        _config[id] = cfg;
        _keys[id] = key;
        for (uint256 i = 0; i < whitelist.length; i++) {
            address w = whitelist[i];
            // Each of these is the swap sender (or the identity behind it) for many people at once, so
            // whitelisting it would exempt everyone who trades through it.
            if (
                w == address(0) || w == msg.sender || w == escrow || w == address(this) || w == address(poolManager)
                    || routerAllowed[w] || !_isWallet(w)
            ) revert InvalidWhitelistEntry();
            _whitelist[id][w] = true;
        }
        // The canonical on-chain record of who is exempt from the snipe tax, emitted even when empty.
        emit WhitelistSet(id, whitelist);
        (Currency token, Currency pair) =
            cfg.tokenIsCurrency0 ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        emit PoolRegistered(id, Currency.unwrap(token), pair, cfg.creatorTaxBps, cfg.baseDest, cfg.taxDest);
    }

    /// @inheritdoc IIgnitionXHook
    /// @dev One-shot per pool: once armed it can only be consumed, never re-armed, so the exemption
    ///      cannot be reused by a later factory swap.
    function armLaunchBuy(PoolId id) external onlyFactory {
        if (!_isRegistered(id)) revert NotRegistered();
        PoolState storage st = _state[id];
        if (st.launchBuy != LaunchBuy.None) revert LaunchBuyAlreadyArmed();
        st.launchBuy = LaunchBuy.Armed;
        emit LaunchBuyArmed(id);
    }

    // ---------------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------------

    function config(PoolId id) external view returns (PoolConfig memory) {
        return _config[id];
    }

    function poolKey(PoolId id) external view returns (PoolKey memory) {
        return _keys[id];
    }

    function launchBuyState(PoolId id) external view returns (LaunchBuy) {
        return _state[id].launchBuy;
    }

    function seeded(PoolId id) external view returns (bool) {
        return _state[id].seeded;
    }

    function isWhitelisted(PoolId id, address wallet) external view returns (bool) {
        return _whitelist[id][wallet];
    }

    function owed(PoolId id, Bucket b) external view returns (uint256) {
        return _owed[id][b];
    }

    function platformOwed(Currency c) external view returns (uint256) {
        return _platformOwed[c];
    }

    // ---------------------------------------------------------------------------------------------
    // Escrow and owner
    // ---------------------------------------------------------------------------------------------

    /// @inheritdoc IIgnitionXHook
    function consume(PoolId id, Bucket b) external onlyEscrow returns (uint256 amount) {
        amount = _owed[id][b];
        _owed[id][b] = 0;
    }

    /// @inheritdoc IIgnitionXHook
    function consumePlatform(Currency c) external onlyEscrow returns (uint256 amount) {
        amount = _platformOwed[c];
        _platformOwed[c] = 0;
    }

    /// @inheritdoc IIgnitionXHook
    function setRouter(address router, bool allowed) external onlyOwner {
        routerAllowed[router] = allowed;
        emit RouterSet(router, allowed);
    }

    /// @inheritdoc IIgnitionXHook
    /// @dev Only redirects where future fees are owed. The ledgers do not record a destination, so the
    ///      escrow first books everything accrued so far to the destinations it accrued under; only
    ///      then are they flipped. The flush moves no tokens, so it cannot be blocked by a token, and if
    ///      it ever reverted the CTO would revert with it rather than misdirect old fees. There is no
    ///      inverse.
    function cto(PoolId id) external onlyOwner {
        if (!_isRegistered(id)) revert NotRegistered();
        PoolConfig storage c = _config[id];
        if (c.ctoDone) revert CtoAlreadyDone();
        IIgnitionXEscrow(escrow).flushForCto(_keys[id]);
        c.baseDest = Dest.Stakers;
        c.taxDest = Dest.Stakers;
        c.ctoDone = true;
        emit Cto(id);
    }

    /// @notice Disabled: without an owner, CTO and the router allowlist could never be used again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // ---------------------------------------------------------------------------------------------
    // Pool and liquidity gates
    // ---------------------------------------------------------------------------------------------

    /// @dev Without this, anyone who predicts a launch's PoolKey could initialise it first at a hostile
    ///      price and make the factory's own initialise revert, or attach this hook to any pool.
    function _beforeInitialize(address sender, PoolKey calldata key, uint160) internal view override returns (bytes4) {
        if (factory == address(0)) revert NotWired();
        if (sender != factory) revert NotFactory();
        if (!_isRegistered(key.toId())) revert NotRegistered();
        return IHooks.beforeInitialize.selector;
    }

    /// @dev Only the factory's launch seed may add liquidity, and only once per pool, so each pool
    ///      holds exactly the one position the factory placed at launch.
    function _beforeAddLiquidity(address sender, PoolKey calldata key, ModifyLiquidityParams calldata, bytes calldata)
        internal
        override
        returns (bytes4)
    {
        if (factory == address(0)) revert NotWired();
        if (sender != factory) revert NotFactory();
        PoolState storage st = _state[key.toId()];
        if (st.seeded) revert AlreadySeeded();
        st.seeded = true;
        return IHooks.beforeAddLiquidity.selector;
    }

    /// @dev Unconditional, for everyone including the factory: the launch liquidity is locked by the
    ///      protocol itself, not by who happens to own the position.
    function _beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        internal
        pure
        override
        returns (bytes4)
    {
        revert LiquidityLocked();
    }

    // ---------------------------------------------------------------------------------------------
    // Swaps
    //
    // V4 lets a hook take value only on the specified side in beforeSwap and only on the unspecified
    // side in afterSwap (brief §3.2). The pair-token fee therefore moves between the two callbacks
    // with the swap shape:
    //
    //   shape           specified   pair fee                                  snipe tax (token)
    //   buy  exact-in   pair in     beforeSwap, floor(in * bps / 1e4)         afterSwap, floor(out * s / 1e4)
    //   buy  exact-out  token out   afterSwap,  ceil(poolIn * bps / (1e4-bps)) reverts inside the window
    //   sell exact-in   token in    afterSwap,  floor(poolOut * bps / 1e4)    none
    //   sell exact-out  pair out    beforeSwap, ceil(out * bps / (1e4-bps))    none
    //
    // Both callbacks recompute everything from the swap params and block.timestamp, which are the
    // same in both, so nothing has to be carried between them.
    // ---------------------------------------------------------------------------------------------

    function _beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        // The escrow's buy-backs are the protocol spending its own fees: charging them would only
        // move value from one ledger to another.
        if (sender == escrow) return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);

        PoolId id = key.toId();
        PoolConfig storage c = _config[id];
        bool tokenIsCurrency0 = c.tokenIsCurrency0;
        bool isBuy = params.zeroForOne != tokenIsCurrency0;
        bool exactIn = params.amountSpecified < 0;

        if (isBuy == exactIn) {
            // The pair token is the specified side: buy exact-in (its input) or sell exact-out (its output).
            uint256 fee = _specifiedFee(params.amountSpecified, exactIn, c.creatorTaxBps);
            if (fee == 0) return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
            _accrueFee(id, tokenIsCurrency0 ? key.currency1 : key.currency0, fee, c.creatorTaxBps);
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(fee.toInt128(), 0), 0);
        }

        // The launched token is the specified side. An exact-out buy inside the snipe window would have
        // to pull up to 100x its output from the pool to tax it, and runs out of range far sooner; the
        // UI buys exact-in, so the shape is simply refused for those three seconds.
        if (isBuy && IgnitionXFeeMath.snipeBps(c.launchTs, block.timestamp) > 0) {
            revert ExactOutputDisabledDuringSnipe();
        }
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function _afterSwap(address sender, PoolKey calldata key, SwapParams calldata params, BalanceDelta delta, bytes calldata)
        internal
        override
        returns (bytes4, int128)
    {
        if (sender == escrow) return (IHooks.afterSwap.selector, 0);

        PoolId id = key.toId();
        PoolConfig storage c = _config[id];
        bool tokenIsCurrency0 = c.tokenIsCurrency0;
        bool isBuy = params.zeroForOne != tokenIsCurrency0;
        bool exactIn = params.amountSpecified < 0;
        // `delta` is the pool's own movement, before any hook delta: positive = paid out by the pool.
        int128 pairDelta = tokenIsCurrency0 ? delta.amount1() : delta.amount0();

        if (isBuy == exactIn) {
            // beforeSwap took its fee from the specified (pair) side, so the swap must have filled the
            // whole remainder: if it stopped early (price limit or the end of the range) the trader
            // would have paid a fee on volume that never traded (brief §3.6.1).
            uint256 fee = _specifiedFee(params.amountSpecified, exactIn, c.creatorTaxBps);
            if (fee > 0 && int256(pairDelta) != params.amountSpecified + int256(fee)) {
                revert PartialFillUnsupported();
            }
            if (isBuy) {
                int128 tokenOut = tokenIsCurrency0 ? delta.amount0() : delta.amount1();
                uint256 tax = _snipeTax(id, c, key, sender, tokenOut);
                return (IHooks.afterSwap.selector, tax.toInt128());
            }
            return (IHooks.afterSwap.selector, 0);
        }

        // The pair token is the unspecified side: the pool's output on an exact-in sell, its input on an
        // exact-out buy. Nothing was taken on the specified side, so a partial fill is harmless here:
        // the fee is charged on what actually traded.
        uint256 magnitude = pairDelta < 0 ? uint256(-int256(pairDelta)) : uint256(int256(pairDelta));
        uint256 bps = IgnitionXFeeMath.totalBps(c.creatorTaxBps);
        uint256 unspecifiedFee =
            exactIn ? IgnitionXFeeMath.feeOnGross(magnitude, bps) : IgnitionXFeeMath.feeOnNet(magnitude, bps);
        if (unspecifiedFee == 0) return (IHooks.afterSwap.selector, 0);
        _accrueFee(id, tokenIsCurrency0 ? key.currency1 : key.currency0, unspecifiedFee, c.creatorTaxBps);
        return (IHooks.afterSwap.selector, unspecifiedFee.toInt128());
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    /// @dev Whitelist entries must be ordinary wallets. For a sender that is not an allowlisted router
    ///      the hook treats the sender itself as the buyer, so a whitelisted contract (an aggregator, or
    ///      any router not on the allowlist) would exempt everyone who trades through it and switch the
    ///      snipe tax off for the whole launch. An address with no code is a wallet; so is an EIP-7702
    ///      delegated EOA, whose code is exactly the 23-byte designator 0xef0100 ++ delegate address,
    ///      because it is still one person's account. Anything else with code is refused.
    function _isWallet(address a) private view returns (bool) {
        uint256 size = a.code.length;
        if (size == 0) return true;
        if (size != 23) return false;
        bytes memory c = a.code;
        return c[0] == 0xef && c[1] == 0x01 && c[2] == 0x00;
    }

    /// @dev Whether `target.<selector>()` answers with exactly `expected`.
    function _names(address target, bytes4 selector, address expected) private view returns (bool) {
        (bool ok, bytes memory ret) = target.staticcall(abi.encodeWithSelector(selector));
        return ok && ret.length >= 32 && abi.decode(ret, (uint256)) == uint256(uint160(expected));
    }

    function _isRegistered(PoolId id) private view returns (bool) {
        return address(_keys[id].hooks) != address(0);
    }

    /// @dev Fee on the specified pair amount: floored on an exact-in buy's input, ceiled on an
    ///      exact-out sell's output so that it is the full rate of the gross the pool pays out.
    function _specifiedFee(int256 amountSpecified, bool exactIn, uint16 creatorTaxBps) private pure returns (uint256) {
        uint256 bps = IgnitionXFeeMath.totalBps(creatorTaxBps);
        // Negating type(int256).min would overflow; this form cannot.
        uint256 amount = exactIn ? uint256(-(amountSpecified + 1)) + 1 : uint256(amountSpecified);
        return exactIn ? IgnitionXFeeMath.feeOnGross(amount, bps) : IgnitionXFeeMath.feeOnNet(amount, bps);
    }

    /// @dev Split the fee once and credit the three ledgers, then mint the whole fee to the escrow in
    ///      one claim, so the ledgers always sum to exactly what the hook took. The tax bucket is
    ///      credited whenever it is non-zero, not only when there is a creator tax: with no tax an odd
    ///      fee still leaves its last wei there.
    function _accrueFee(PoolId id, Currency pair, uint256 fee, uint16 creatorTaxBps) private {
        (uint256 platform, uint256 baseDest, uint256 tax) = IgnitionXFeeMath.split(fee, creatorTaxBps);
        _platformOwed[pair] += platform;
        _owed[id][Bucket.BaseDest] += baseDest;
        if (tax > 0) _owed[id][Bucket.Tax] += tax;
        poolManager.mint(escrow, pair.toId(), fee);
        emit FeeTaken(id, platform, baseDest, tax);
    }

    /// @dev The snipe tax on an exact-in buy, taken from the launched-token output and owed to the
    ///      platform. Returns the amount the hook keeps (0 outside the window or for an exempt buyer).
    function _snipeTax(PoolId id, PoolConfig storage c, PoolKey calldata key, address sender, int128 tokenOut)
        private
        returns (uint256 tax)
    {
        uint256 rate = IgnitionXFeeMath.snipeBps(c.launchTs, block.timestamp);
        if (rate == 0 || tokenOut <= 0) return 0;

        // Exemption 1: the factory's single armed buy, in the launch second itself.
        if (sender == factory && block.timestamp == c.launchTs) {
            PoolState storage st = _state[id];
            if (st.launchBuy == LaunchBuy.Armed) {
                st.launchBuy = LaunchBuy.Consumed;
                return 0;
            }
        }
        // Exemption 2: a whitelisted wallet. Behind an allowlisted router the buyer is the router's
        // `msgSender()`; otherwise it is the swap sender itself. hookData and tx.origin are never read.
        // A router that cannot name anyone resolves to address(0), which is never exempt.
        address buyer = routerAllowed[sender] ? _routerMsgSender(sender) : sender;
        if (buyer != address(0) && _whitelist[id][buyer]) return 0;

        tax = IgnitionXFeeMath.feeOnGross(uint256(int256(tokenOut)), rate);
        if (tax == 0) return 0;
        Currency token = c.tokenIsCurrency0 ? key.currency0 : key.currency1;
        _platformOwed[token] += tax;
        poolManager.mint(escrow, token.toId(), tax);
        emit SnipeTaxTaken(id, buyer, tax);
    }

    /// @dev `IMsgSender(router).msgSender()` as a raw staticcall that can never revert: a router that
    ///      reverts, runs out of its capped gas, returns too little or returns a non-address word gets
    ///      no exemption (address 0), instead of bubbling a revert into the swap. Only the first 32
    ///      bytes are ever copied.
    function _routerMsgSender(address router) private view returns (address who) {
        bytes4 selector = IMsgSender.msgSender.selector;
        uint256 callGas = ROUTER_CALL_GAS;
        assembly ("memory-safe") {
            mstore(0x00, selector)
            let ok := staticcall(callGas, router, 0x00, 0x04, 0x00, 0x20)
            if and(ok, gt(returndatasize(), 0x1f)) {
                let word := mload(0x00)
                if iszero(shr(160, word)) { who := word }
            }
        }
    }
}
