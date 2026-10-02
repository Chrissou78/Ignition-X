// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint96} from "@uniswap/v4-core/src/libraries/FixedPoint96.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {IHoodXHook, PoolConfig, Dest, Bucket} from "./interfaces/IHoodXHook.sol";
import {IHoodXEscrow, IRewardReceiver, IStakingPoolV2} from "./interfaces/IHoodXEscrow.sol";

interface IBurnable {
    function burn(uint256 amount) external;
}

/// @title FeeEscrowV2
/// @notice Holds every fee the hook takes, as ERC-6909 claims on the PoolManager, and pays them out.
///         Anyone may trigger a payout; nobody chooses where it goes:
///         - `sweepPlatform(c)` pays the platform's ledger in currency `c` (its 0.5% share in the pair
///           token, and the snipe tax in the launched token) to the fee wallet;
///         - `distribute(key)` pays a launch's base-destination share and creator tax to the
///           destination each one has: its staking pool, its creator's vault, or a buy-back of the
///           launched token that is then burned.
///         Every payout is `unlock -> burn claims -> take` (brief §3.5), so tokens leave the
///         PoolManager only here, never in a swap.
/// @dev Owed amounts live in two places. The hook's ledgers (`owed(id, bucket)`) grow with every swap
///      and do not record a destination. Each `distribute` (and `cto`, through `flushForCto`) first
///      books them into this contract's per-destination ledger `pending(id, dest)` using the
///      destinations in force at that moment, then pays from `pending`. Whatever cannot be paid yet
///      stays in `pending`:
///      - Stakers, while the staking pool has no stake at all: the reward carries over to whoever
///        stakes next, rather than being lost in an empty pool or sent elsewhere.
///      - Burn, beyond the per-call cap, inside the snipe window, or already bought back this second.
///      So for every launch: escrow claims in the pair token = platform ledger + hook ledgers +
///      pending, summed over launches.
contract FeeEscrowV2 is IUnlockCallback, IHoodXEscrow, Ownable2Step, ReentrancyGuardTransient {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    /// @notice A buy-back spends at most 1% of the pool's pair-token reserve per call.
    uint256 public constant MAX_BUYBACK_BPS = 100;
    /// @notice A buy-back moves the launched token's price by at most 2% per call.
    uint256 public constant MAX_PRICE_IMPACT_BPS = 200;
    /// @notice No buy-back while the snipe tax is live (the first three seconds after launch): the
    ///         escrow's swaps pay no hook fees and no snipe tax, so a buy-back in the window would be
    ///         the one untaxed buy.
    uint256 public constant SNIPE_WINDOW = 3;

    /// @dev sqrt(1 + MAX_PRICE_IMPACT_BPS / 1e4) = sqrt(1.02) = 1.009950493836207..., scaled by 1e12 and
    ///      rounded down, so the limit it gives is always within 2%. Price is sqrtPrice squared.
    uint256 private constant SQRT_IMPACT_E12 = 1_009_950_493_836;
    uint256 private constant E12 = 1e12;

    uint8 private constant ACTION_SWEEP = 0;
    uint8 private constant ACTION_DISTRIBUTE = 1;

    IPoolManager public immutable poolManager;
    IHoodXHook public immutable hook;

    address public feeWallet;

    /// @notice Booked to a destination but not yet paid out (see the contract notes).
    mapping(PoolId id => mapping(Dest d => uint256)) public pending;
    /// @notice Timestamp of a launch's last buy-back: at most one per pool per second.
    mapping(PoolId id => uint256) public lastBuybackAt;

    error ZeroAddress();
    error NotHook();
    error NotPoolManager();
    error NotRegistered();
    error RenounceDisabled();

    event FeeWalletSet(address indexed feeWallet);
    event Distributed(PoolId indexed id, Dest dest, uint256 amount);
    event BoughtBackAndBurned(PoolId indexed id, uint256 pairIn, uint256 tokensBurned);
    event PlatformSwept(Currency indexed c, uint256 amount);
    event FlushedForCto(PoolId indexed id, uint256 baseDest, uint256 tax);

    struct Payout {
        PoolId id;
        PoolKey key;
        PoolConfig cfg;
        uint256 toStakers;
        uint256 toCreator;
        uint256 burnIn;
    }

    constructor(IPoolManager pm, IHoodXHook hook_, address owner_, address feeWallet_) Ownable(owner_) {
        if (address(pm) == address(0) || address(hook_) == address(0) || feeWallet_ == address(0)) {
            revert ZeroAddress();
        }
        poolManager = pm;
        hook = hook_;
        feeWallet = feeWallet_;
        emit FeeWalletSet(feeWallet_);
    }

    /// @dev Native ETH arrives only from the PoolManager's `take`, on its way to a staking pool or vault.
    receive() external payable {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
    }

    // ---------------------------------------------------------------------------------------------
    // Owner
    // ---------------------------------------------------------------------------------------------

    /// @notice A bad fee wallet can only block the platform's own sweeps: it is never paid in a swap.
    function setFeeWallet(address wallet) external onlyOwner {
        if (wallet == address(0)) revert ZeroAddress();
        feeWallet = wallet;
        emit FeeWalletSet(wallet);
    }

    /// @notice Disabled: without an owner the fee wallet could never be changed again.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // ---------------------------------------------------------------------------------------------
    // Payouts (anyone)
    // ---------------------------------------------------------------------------------------------

    /// @notice Pay the platform ledger in currency `c` to the fee wallet. A no-op when nothing is owed.
    function sweepPlatform(Currency c) external nonReentrant {
        uint256 amount = hook.consumePlatform(c);
        if (amount == 0) return;
        poolManager.unlock(abi.encode(ACTION_SWEEP, abi.encode(c, amount)));
        emit PlatformSwept(c, amount);
    }

    /// @notice Book a launch's accrued fees to its destinations and pay out what can be paid now.
    /// @dev Only pools registered with the hook, and always with the hook's stored key, so a buy-back
    ///      (which pays no hook fees) can only ever run in a HoodX launch pool.
    function distribute(PoolKey calldata key) external nonReentrant {
        PoolId id = key.toId();
        PoolKey memory k = hook.poolKey(id);
        if (address(k.hooks) != address(hook)) revert NotRegistered();
        PoolConfig memory cfg = hook.config(id);
        _book(id, cfg);

        uint256 toStakers = pending[id][Dest.Stakers];
        if (toStakers > 0 && IStakingPoolV2(cfg.stakingPool).totalStaked() == 0) toStakers = 0;
        uint256 toCreator = pending[id][Dest.Creator];
        uint256 burnIn = _buybackAmount(id, cfg);
        if (toStakers == 0 && toCreator == 0 && burnIn == 0) return;

        poolManager.unlock(
            abi.encode(ACTION_DISTRIBUTE, abi.encode(Payout(id, k, cfg, toStakers, toCreator, burnIn)))
        );
    }

    /// @notice Hook only, from `cto` before it flips the destinations: book everything accrued so far
    ///         to the destinations it accrued under. Moves no tokens, so it cannot fail on a token's
    ///         behaviour and block a CTO; the next `distribute` pays it out.
    function flushForCto(PoolKey calldata key) external nonReentrant {
        if (msg.sender != address(hook)) revert NotHook();
        PoolId id = key.toId();
        (uint256 base, uint256 tax) = _book(id, hook.config(id));
        emit FlushedForCto(id, base, tax);
    }

    /// @notice The most a single buy-back may spend now: 1% of the pool's pair-token reserve at the
    ///         current price. V4 keeps no per-pool balances, so the reserve is the virtual one of the
    ///         in-range liquidity (L / sqrtP for currency0, L * sqrtP for currency1), which is also what
    ///         sets the price impact. Zero for a pool with no in-range liquidity or no price yet.
    function maxBuybackPerCall(PoolId id) external view returns (uint256) {
        return _maxBuyback(id, !hook.config(id).tokenIsCurrency0);
    }

    // ---------------------------------------------------------------------------------------------
    // Unlock callback
    // ---------------------------------------------------------------------------------------------

    /// @dev Reached only through this contract's own `unlock` calls, which all sit behind nonReentrant.
    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (uint8 action, bytes memory data) = abi.decode(raw, (uint8, bytes));
        if (action == ACTION_SWEEP) {
            (Currency c, uint256 amount) = abi.decode(data, (Currency, uint256));
            poolManager.burn(address(this), c.toId(), amount);
            poolManager.take(c, feeWallet, amount);
        } else {
            Payout memory p = abi.decode(data, (Payout));
            Currency pair = p.cfg.tokenIsCurrency0 ? p.key.currency1 : p.key.currency0;
            if (p.toStakers > 0) {
                pending[p.id][Dest.Stakers] -= p.toStakers;
                _pay(pair, p.cfg.stakingPool, p.toStakers);
                emit Distributed(p.id, Dest.Stakers, p.toStakers);
            }
            if (p.toCreator > 0) {
                pending[p.id][Dest.Creator] -= p.toCreator;
                _pay(pair, p.cfg.creatorVault, p.toCreator);
                emit Distributed(p.id, Dest.Creator, p.toCreator);
            }
            if (p.burnIn > 0) _buyback(p, pair);
        }
        return "";
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    /// @dev Move the hook's two ledgers for `id` into `pending`, under the destinations in `cfg`.
    function _book(PoolId id, PoolConfig memory cfg) private returns (uint256 base, uint256 tax) {
        base = hook.consume(id, Bucket.BaseDest);
        if (base > 0) pending[id][cfg.baseDest] += base;
        tax = hook.consume(id, Bucket.Tax);
        if (tax > 0) pending[id][cfg.taxDest] += tax;
    }

    /// @dev Redeem `amount` of the escrow's claims and hand it to a reward receiver. Native ETH comes
    ///      to the escrow and goes on as the call's value; an ERC-20 is taken straight to the receiver.
    function _pay(Currency c, address to, uint256 amount) private {
        poolManager.burn(address(this), c.toId(), amount);
        if (c.isAddressZero()) {
            poolManager.take(c, address(this), amount);
            IRewardReceiver(to).notifyReward{value: amount}(amount);
        } else {
            poolManager.take(c, to, amount);
            IRewardReceiver(to).notifyReward(amount);
        }
    }

    function _buybackAmount(PoolId id, PoolConfig memory cfg) private view returns (uint256) {
        uint256 owedBurn = pending[id][Dest.Burn];
        if (owedBurn == 0) return 0;
        if (block.timestamp < uint256(cfg.launchTs) + SNIPE_WINDOW) return 0;
        if (lastBuybackAt[id] == block.timestamp) return 0;
        uint256 cap = _maxBuyback(id, !cfg.tokenIsCurrency0);
        return owedBurn < cap ? owedBurn : cap;
    }

    function _maxBuyback(PoolId id, bool pairIsCurrency0) private view returns (uint256) {
        (uint160 sqrtP,,,) = poolManager.getSlot0(id);
        if (sqrtP == 0) return 0;
        uint256 liquidity = poolManager.getLiquidity(id);
        uint256 reserve = pairIsCurrency0
            ? FullMath.mulDiv(liquidity, FixedPoint96.Q96, sqrtP)
            : FullMath.mulDiv(liquidity, sqrtP, FixedPoint96.Q96);
        return reserve * MAX_BUYBACK_BPS / 10_000;
    }

    /// @dev Exact-in buy of the launched token with up to `p.burnIn` of the pair, stopped at a price 2%
    ///      away from the current one. Only what the pool actually took is paid (by burning that much of
    ///      the escrow's claims) and removed from the ledger; the tokens bought are burned. The swap's
    ///      sender is this contract, so the hook charges it nothing.
    function _buyback(Payout memory p, Currency pair) private {
        bool zeroForOne = !p.cfg.tokenIsCurrency0;
        (uint160 sqrtP,,,) = poolManager.getSlot0(p.id);
        uint160 limit = _priceLimit(sqrtP, zeroForOne);
        // At the edge of the price space there is no room to move in the buy direction.
        if (zeroForOne ? limit >= sqrtP : limit <= sqrtP) return;

        BalanceDelta d = poolManager.swap(
            p.key,
            SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(p.burnIn), sqrtPriceLimitX96: limit}),
            ""
        );
        (int128 pairDelta, int128 tokenDelta) = zeroForOne ? (d.amount0(), d.amount1()) : (d.amount1(), d.amount0());
        uint256 paid = uint256(int256(-pairDelta));
        uint256 got = uint256(int256(tokenDelta));
        if (paid == 0) return;

        poolManager.burn(address(this), pair.toId(), paid);
        if (got > 0) {
            Currency token = zeroForOne ? p.key.currency1 : p.key.currency0;
            poolManager.take(token, address(this), got);
            IBurnable(Currency.unwrap(token)).burn(got);
        }
        pending[p.id][Dest.Burn] -= paid;
        lastBuybackAt[p.id] = block.timestamp;
        emit Distributed(p.id, Dest.Burn, paid);
        emit BoughtBackAndBurned(p.id, paid, got);
    }

    /// @dev sqrtPrice for a 2% move of the token's price in the buy direction, clamped inside the
    ///      PoolManager's valid range. Buying with currency0 lowers sqrtPrice, with currency1 raises it;
    ///      both roundings keep the move at or under 2%.
    function _priceLimit(uint160 sqrtP, bool zeroForOne) private pure returns (uint160) {
        if (zeroForOne) {
            uint256 down = FullMath.mulDivRoundingUp(sqrtP, E12, SQRT_IMPACT_E12);
            return down <= TickMath.MIN_SQRT_PRICE ? TickMath.MIN_SQRT_PRICE + 1 : uint160(down);
        }
        uint256 up = FullMath.mulDiv(sqrtP, SQRT_IMPACT_E12, E12);
        return up >= TickMath.MAX_SQRT_PRICE ? TickMath.MAX_SQRT_PRICE - 1 : uint160(up);
    }
}
