// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IMsgSender} from "@uniswap/v4-periphery/src/interfaces/IMsgSender.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Test-only router that behaves like the Universal Router as far as the hook can tell:
///         it is the `sender` of the swap, and `msgSender()` names the account that called it.
///         Pays from and pays out to that account.
contract MockMsgSenderRouter is IUnlockCallback, IMsgSender {
    IPoolManager public immutable manager;
    address private _locker;

    error NotManager();

    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    /// @notice When set, `msgSender()` burns every unit of gas it is given, to model a hostile or broken
    ///         router that the owner has allowlisted.
    bool public burnGas;

    function setBurnGas(bool burn) external {
        burnGas = burn;
    }

    function msgSender() external view returns (address) {
        if (burnGas) {
            uint256 i;
            while (gasleft() > 0) i++;
        }
        return _locker;
    }

    function swap(PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        external
        payable
        returns (BalanceDelta delta)
    {
        _locker = msg.sender;
        delta = abi.decode(manager.unlock(abi.encode(msg.sender, key, params, hookData)), (BalanceDelta));
        _locker = address(0);
        if (address(this).balance > 0) {
            (bool ok,) = msg.sender.call{value: address(this).balance}("");
            require(ok);
        }
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert NotManager();
        (address payer, PoolKey memory key, SwapParams memory params, bytes memory hookData) =
            abi.decode(raw, (address, PoolKey, SwapParams, bytes));
        BalanceDelta delta = manager.swap(key, params, hookData);
        _settle(key.currency0, payer, delta.amount0());
        _settle(key.currency1, payer, delta.amount1());
        return abi.encode(delta);
    }

    function _settle(Currency c, address payer, int128 d) private {
        if (d < 0) {
            uint256 amt = uint256(-int256(d));
            if (c.isAddressZero()) {
                manager.settle{value: amt}();
            } else {
                manager.sync(c);
                IERC20(Currency.unwrap(c)).transferFrom(payer, address(manager), amt);
                manager.settle();
            }
        } else if (d > 0) {
            manager.take(c, payer, uint256(int256(d)));
        }
    }
}
