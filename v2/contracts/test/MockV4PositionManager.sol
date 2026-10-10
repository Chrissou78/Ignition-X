// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

/// @notice V4 PositionManager shape for fee collection: `modifyLiquidities` accepts exactly
///         DECREASE_LIQUIDITY(tokenId, 0, ...) then TAKE_PAIR(currency0, currency1, recipient) from the
///         position's owner, and pays the owed amounts (native ETH included) to the recipient.
contract MockV4PositionManager is ERC721 {
    uint256 public nextId = 1;
    mapping(uint256 => PoolKey) private _keys;
    mapping(uint256 => uint256[2]) public owed;
    address public lastRecipient;

    constructor() ERC721("V4 Positions", "UNI-V4-POSM") {}

    receive() external payable {}

    function mint(address to, PoolKey calldata key) external returns (uint256 id) {
        id = nextId++;
        _keys[id] = key;
        _mint(to, id);
    }

    function setOwed(uint256 id, uint256 a0, uint256 a1) external {
        owed[id] = [a0, a1];
    }

    function getPoolAndPositionInfo(uint256 id) external view returns (PoolKey memory, uint256) {
        return (_keys[id], 0);
    }

    function modifyLiquidities(bytes calldata unlockData, uint256) external payable {
        (bytes memory actions, bytes[] memory params) = abi.decode(unlockData, (bytes, bytes[]));
        require(actions.length == 2 && uint8(actions[0]) == 0x01 && uint8(actions[1]) == 0x11, "actions");
        (uint256 id, uint256 liquidity,,,) = abi.decode(params[0], (uint256, uint256, uint128, uint128, bytes));
        require(liquidity == 0, "liquidity");
        require(_isAuthorized(ownerOf(id), msg.sender, id), "not approved");
        (Currency c0, Currency c1, address recipient) = abi.decode(params[1], (Currency, Currency, address));
        PoolKey memory k = _keys[id];
        require(Currency.unwrap(c0) == Currency.unwrap(k.currency0) && Currency.unwrap(c1) == Currency.unwrap(k.currency1), "pair");
        uint256[2] memory o = owed[id];
        delete owed[id];
        lastRecipient = recipient;
        _pay(c0, recipient, o[0]);
        _pay(c1, recipient, o[1]);
    }

    function _pay(Currency c, address to, uint256 amount) private {
        if (amount == 0) return;
        if (Currency.unwrap(c) == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            require(ok, "eth");
        } else {
            IERC20(Currency.unwrap(c)).transfer(to, amount);
        }
    }
}
