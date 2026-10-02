// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Test-only contract that plays a role the hook gates by `sender` address: registered as
///         the hook's factory it seeds liquidity and makes the factory's launch buys; registered as
///         the escrow it makes fee-free buy-backs. The hook sees the address that called
///         `PoolManager.unlock`, so these roles need a contract, not an EOA. `exec` lets tests call
///         the hook's factory-only and escrow-only functions as this contract.
/// @dev Pays and receives with its own balances; tests fund it first.
contract SeedHelper is IUnlockCallback {
    using TransientStateLibrary for IPoolManager;

    IPoolManager public immutable manager;

    /// @notice What the hook reads when it is wired to this contract as its factory: the real factory
    ///         names its hook and its escrow, so tests set these before `hook.initialize`.
    address public hook;
    address public escrow;

    event Swapped(int128 amount0, int128 amount1);
    event FlushedForCto(bytes32 id);

    error NotManager();

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    receive() external payable {}

    function setWiring(address hook_, address escrow_) external {
        hook = hook_;
        escrow = escrow_;
    }

    /// @notice Stands in for FeeEscrowV2's flush when this contract plays the escrow: the hook calls it
    ///         from `cto` before flipping the destinations, and the event lets tests see that it did.
    function flushForCto(PoolKey calldata key) external {
        emit FlushedForCto(keccak256(abi.encode(key)));
    }

    /// @notice Call `target` as this contract, bubbling up any revert unchanged.
    function exec(address target, bytes calldata data) external payable returns (bytes memory ret) {
        bool ok;
        (ok, ret) = target.call{value: msg.value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    /// @notice Several calls as this contract in one transaction, the way the real factory registers,
    ///         initialises and seeds a pool inside its launch transaction. A target of this contract
    ///         itself (e.g. `modifyLiquidity`) keeps it as the PoolManager's unlock caller.
    function batch(address[] calldata targets, bytes[] calldata data) external payable {
        for (uint256 i = 0; i < targets.length; i++) {
            (bool ok, bytes memory ret) = targets[i].call(data[i]);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
    }

    /// @notice Liquidity that places exactly `amount` of the launched token (and nothing else) in
    ///         [tickLower, tickUpper] when the price sits at the token's edge of the range.
    function liquidityFor(int24 tickLower, int24 tickUpper, bool tokenIsCurrency0, uint256 amount)
        public
        pure
        returns (uint128)
    {
        uint160 a = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 b = TickMath.getSqrtPriceAtTick(tickUpper);
        return tokenIsCurrency0
            ? LiquidityAmounts.getLiquidityForAmount0(a, b, amount)
            : LiquidityAmounts.getLiquidityForAmount1(a, b, amount);
    }

    function sqrtPriceAtTick(int24 tick) external pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(tick);
    }

    function modifyLiquidity(PoolKey calldata key, int24 tickLower, int24 tickUpper, int256 liquidityDelta)
        external
    {
        manager.unlock(abi.encode(uint8(0), abi.encode(key, tickLower, tickUpper, liquidityDelta)));
    }

    /// @notice Run one or more swaps inside a single unlock (so in the same transaction and block),
    ///         then settle the net amounts. Emits `Swapped` with the caller delta of each swap.
    function swap(PoolKey calldata key, SwapParams[] calldata params) external payable {
        manager.unlock(abi.encode(uint8(1), abi.encode(key, params)));
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert NotManager();
        (uint8 kind, bytes memory data) = abi.decode(raw, (uint8, bytes));
        PoolKey memory key;
        if (kind == 0) {
            int24 tickLower;
            int24 tickUpper;
            int256 liquidityDelta;
            (key, tickLower, tickUpper, liquidityDelta) = abi.decode(data, (PoolKey, int24, int24, int256));
            manager.modifyLiquidity(
                key,
                ModifyLiquidityParams({
                    tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(0)
                }),
                ""
            );
        } else {
            SwapParams[] memory params;
            (key, params) = abi.decode(data, (PoolKey, SwapParams[]));
            for (uint256 i = 0; i < params.length; i++) {
                BalanceDelta d = manager.swap(key, params[i], "");
                emit Swapped(d.amount0(), d.amount1());
            }
        }
        _settle(key.currency0);
        _settle(key.currency1);
        return "";
    }

    function _settle(Currency c) private {
        int256 d = manager.currencyDelta(address(this), c);
        if (d < 0) {
            uint256 amt = uint256(-d);
            if (c.isAddressZero()) {
                manager.settle{value: amt}();
            } else {
                manager.sync(c);
                IERC20(Currency.unwrap(c)).transfer(address(manager), amt);
                manager.settle();
            }
        } else if (d > 0) {
            manager.take(c, address(this), uint256(d));
        }
    }
}
