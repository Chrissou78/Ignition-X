// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";

/// @title LaunchToken
/// @notice Fixed-supply ERC20 minted entirely to the LaunchFactory at creation.
/// @dev No presale, no team allocation, no mint function post-deployment.
contract LaunchToken is ERC20, ERC20Burnable {
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether; // 1B, 18 decimals

    constructor(
        string memory name_,
        string memory symbol_,
        address recipient
    ) ERC20(name_, symbol_) {
        _mint(recipient, TOTAL_SUPPLY);
    }
}
