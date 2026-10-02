// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test-only pair token with a chosen number of decimals, so the factory can be tested against
///         a 6-decimal pair like USDG as well as 18-decimal ones. The decimals are an immutable, so
///         copying the runtime code to another address (to fix which side of the pool it sorts to)
///         keeps them.
contract MockERC20Decimals is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
