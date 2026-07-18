// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";

library LauncherTypes {
    struct Socials {
        string telegram;
        string twitter;
        string discord;
        string website;
        string farcaster;
    }

    struct TokenInfo {
        address deployer;
        string logo;
        string description;
        Socials socials;
    }
}

/// @title LaunchToken
/// @notice Fixed-supply ERC20 minted entirely to the LaunchFactory at creation.
/// @dev No presale, no team allocation, no mint function post-deployment.
///      Logo/description/socials are stored on-chain at construction time so
///      metadata is portable and doesn't depend on any off-chain database.
contract LaunchToken is ERC20, ERC20Burnable {
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether; // 1B, 18 decimals

    LauncherTypes.TokenInfo private _tokenInfo;

    constructor(
        string memory name_,
        string memory symbol_,
        address recipient,
        LauncherTypes.TokenInfo memory info
    ) ERC20(name_, symbol_) {
        _mint(recipient, TOTAL_SUPPLY);
        _tokenInfo = info;
    }

    function getTokenInfo() external view returns (LauncherTypes.TokenInfo memory) {
        return _tokenInfo;
    }

    function deployer() external view returns (address) {
        return _tokenInfo.deployer;
    }

    function logo() external view returns (string memory) {
        return _tokenInfo.logo;
    }

    function description() external view returns (string memory) {
        return _tokenInfo.description;
    }

    function socials() external view returns (LauncherTypes.Socials memory) {
        return _tokenInfo.socials;
    }
}
