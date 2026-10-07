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

import {IIgnitionXHook, PoolConfig, Dest, Bucket} from "./interfaces/IIgnitionXHook.sol";
import {IIgnitionXEscrow, IRewardReceiver} from "./interfaces/IIgnitionXEscrow.sol";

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
///           launched token that is then burned;
///         - `distributeStakers(id)` does the same for the Stakers destination only. Each launch's
///           staking pool calls it before every stake, unstake and claim, as V1's StakingPool harvests
///           from its FeeLocker, so fees always reach the stake that was in place while they accrued.
///         Every payout is `unlock -> burn claims -> take` (brief §3.5), so tokens leave the
///         PoolManager only here, never in a swap.
/// @dev Owed amounts live in two places. The hook's ledgers (`owed(id, bucket)`) grow with every swap
///      and do not record a destination. Each `distribute` (and `cto`, through `flushForCto`) first
///      books them into this contract's per-destination ledger `pending(id, dest)` using the
///      destinations in force at that moment, then pays from `pending`. Whatever cannot be paid yet
///      stays in `pending`: Burn beyond the per-call cap, inside the snipe window or already bought back
///      this second, and any destination whose payout failed (see below). So escrow claims in the pair
///      token = platform ledger + hook ledgers + pending, summed over launches.
///
///      A Stakers payout always goes to the staking pool; if nothing is staked there, the pool forwards
///      it to the platform fee wallet, as V1's StakingPool does.
///
///      Each destination is paid in its own `unlock`, wrapped in try/catch: a recipient that cannot be
///      paid (an issuer-frozen vault, say) only defers its own destination, which stays in `pending`
///      and emits `PayoutDeferred`; the other destination and the buy-back still go through. The same
///      applies when `distribute` is called from inside another PoolManager unlock (a router or hook
///      callback): unlocks cannot nest, so every payout is deferred and nothing moves. `sweepPlatform`
///      has a single recipient and simply reverts in that case.
///
///      A payout that fails having used up nearly all the gas it was given is not deferred: the whole
///      call reverts instead (`PayoutOutOfGas`). Every recipient here is one of our own contracts, the
///      owner's fee wallet or an allowlisted pair token, none of which burns all its gas when it refuses
///      a payment, so a failure that leaves almost no gas is the caller's gas limit, not the recipient.
///      Without this rule a caller could pick a gas limit that starves the payout and have it recorded
///      as a recipient failure, cheaply and on purpose. The threshold is an eighth of the gas left
///      before the payout rather than the 1/64 that EIP-150 keeps back from a single call, because the
///      payout reaches the recipient several calls deep (PoolManager, this contract's callback, the
///      token or the receiver, and a proxy behind the token), and each level that runs out of gas hands
///      back its own 1/64 to the level above.
contract FeeEscrowV2 is IUnlockCallback, IIgnitionXEscrow, Ownable2Step, ReentrancyGuardTransient {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    /// @notice A buy-back spends at most 0.25% of the pool's pair-token reserve per call.
    uint256 public constant MAX_BUYBACK_BPS = 25;
    /// @notice A buy-back moves the launched token's price by at most 0.5% per call.
    uint256 public constant MAX_PRICE_IMPACT_BPS = 50;
    /// @notice No buy-back while the snipe tax is live (the first three seconds after launch): the
    ///         escrow's swaps pay no hook fees and no snipe tax, so a buy-back in the window would be
    ///         the one untaxed buy.
    uint256 public constant SNIPE_WINDOW = 3;

    /// @dev sqrt(1 + MAX_PRICE_IMPACT_BPS / 1e4) = sqrt(1.005) = 1.002496882788171..., scaled by 1e12 and
    ///      rounded down, so the limit it gives is always within 0.5%. Price is sqrtPrice squared.
    uint256 private constant SQRT_IMPACT_E12 = 1_002_496_882_788;
    uint256 private constant E12 = 1e12;

    uint8 private constant ACTION_SWEEP = 0;
    uint8 private constant ACTION_PAY = 1;

    IPoolManager public immutable poolManager;
    IIgnitionXHook public immutable hook;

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
    error PayoutOutOfGas();

    event FeeWalletSet(address indexed feeWallet);
    event Distributed(PoolId indexed id, Dest dest, uint256 amount);
    event BoughtBackAndBurned(PoolId indexed id, uint256 pairIn, uint256 tokensBurned);
    event PlatformSwept(Currency indexed c, uint256 amount);
    event FlushedForCto(PoolId indexed id, uint256 baseDest, uint256 tax);
    event PayoutDeferred(PoolId indexed id, Dest dest);

    /// @dev One destination's payout, carried through `unlock`. For Burn, `amount` is the pair to spend.
    struct Payout {
        PoolId id;
        PoolKey key;
        PoolConfig cfg;
        Dest dest;
        uint256 amount;
    }

    constructor(IPoolManager pm, IIgnitionXHook hook_, address owner_, address feeWallet_) Ownable(owner_) {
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
    /// @dev Only pools registered with the hook (see `_load`). Booking moves no tokens; each payout then
    ///      runs in its own unlock (see the contract notes).
    function distribute(PoolKey calldata key) external nonReentrant {
        PoolId id = key.toId();
        (PoolKey memory k, PoolConfig memory cfg) = _load(id);
        _book(id, cfg);

        _tryPay(Payout(id, k, cfg, Dest.Stakers, pending[id][Dest.Stakers]));
        _tryPay(Payout(id, k, cfg, Dest.Creator, pending[id][Dest.Creator]));
        _tryPay(Payout(id, k, cfg, Dest.Burn, _buybackAmount(id, cfg)));
    }

    /// @notice Book a launch's accrued fees to its destinations, as `distribute` does, and pay only its
    ///         stakers' share now. The creator's share and the buy-back stay booked for `distribute`.
    /// @dev Called by the launch's staking pool before every stake, unstake and claim (V1's
    ///      harvest-first rule), so it is kept to the one payout a change of stake depends on: no
    ///      buy-back swap and no vault transfer ride on a staker's transaction. It is permissionless like
    ///      `distribute`, since it can only pay what is owed to where it is owed. The stakers' payout calls
    ///      back into the staking pool (`notifyReward`), which is why the pool calls this before entering
    ///      its own reentrancy guard. Inside another PoolManager unlock the payout is deferred like any
    ///      other, and the staking pool reads `pending` afterwards to see whether it was.
    function distributeStakers(PoolId id) external nonReentrant {
        (PoolKey memory k, PoolConfig memory cfg) = _load(id);
        _book(id, cfg);
        _tryPay(Payout(id, k, cfg, Dest.Stakers, pending[id][Dest.Stakers]));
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

    /// @notice The most a single buy-back may spend now: 0.25% of the pool's pair-token reserve at the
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
            if (p.dest == Dest.Burn) {
                _buyback(p, pair);
            } else {
                pending[p.id][p.dest] -= p.amount;
                _pay(pair, p.dest == Dest.Stakers ? p.cfg.stakingPool : p.cfg.creatorVault, p.amount);
                emit Distributed(p.id, p.dest, p.amount);
            }
        }
        return "";
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    /// @dev A registered launch's key and config, from the hook. Only pools registered with the hook are
    ///      ever paid out, and always with the hook's stored key, so a buy-back (which pays no hook fees)
    ///      can only run in an Ignition X launch pool.
    function _load(PoolId id) private view returns (PoolKey memory k, PoolConfig memory cfg) {
        k = hook.poolKey(id);
        if (address(k.hooks) != address(hook)) revert NotRegistered();
        cfg = hook.config(id);
    }

    /// @dev Move the hook's two ledgers for `id` into `pending`, under the destinations in `cfg`.
    function _book(PoolId id, PoolConfig memory cfg) private returns (uint256 base, uint256 tax) {
        base = hook.consume(id, Bucket.BaseDest);
        if (base > 0) pending[id][cfg.baseDest] += base;
        tax = hook.consume(id, Bucket.Tax);
        if (tax > 0) pending[id][cfg.taxDest] += tax;
    }

    /// @dev One destination in its own unlock. If anything in it reverts, the whole unlock (ledger
    ///      update included) is rolled back, so the amount simply stays in `pending` for a later call,
    ///      unless the failure used up the gas (see the contract notes), which reverts the whole call.
    function _tryPay(Payout memory p) private {
        if (p.amount == 0) return;
        bytes memory data = abi.encode(ACTION_PAY, abi.encode(p));
        uint256 gasBefore = gasleft();
        try poolManager.unlock(data) {}
        catch {
            if (gasleft() <= gasBefore / 8) revert PayoutOutOfGas();
            emit PayoutDeferred(p.id, p.dest);
        }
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

    /// @dev Exact-in buy of the launched token with up to `p.amount` of the pair, stopped at a price 0.5%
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
            SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(p.amount), sqrtPriceLimitX96: limit}),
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

    /// @dev sqrtPrice for a 0.5% move of the token's price in the buy direction, clamped inside the
    ///      PoolManager's valid range. Buying with currency0 lowers sqrtPrice, with currency1 raises it;
    ///      both roundings keep the move at or under 0.5%.
    function _priceLimit(uint160 sqrtP, bool zeroForOne) private pure returns (uint160) {
        if (zeroForOne) {
            uint256 down = FullMath.mulDivRoundingUp(sqrtP, E12, SQRT_IMPACT_E12);
            return down <= TickMath.MIN_SQRT_PRICE ? TickMath.MIN_SQRT_PRICE + 1 : uint160(down);
        }
        uint256 up = FullMath.mulDiv(sqrtP, SQRT_IMPACT_E12, E12);
        return up >= TickMath.MAX_SQRT_PRICE ? TickMath.MAX_SQRT_PRICE - 1 : uint160(up);
    }
}
