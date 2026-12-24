// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {Dest} from "./IIgnitionXHook.sol";

/// @notice The same shapes as `LauncherTypes.Socials` and `LauncherTypes.TokenInfo` in LaunchToken.sol.
///         LaunchToken is compiled with 0.8.24 (it is V1's file, byte for byte), so this 0.8.26 code
///         cannot import it; the ABI encoding of these tuples is identical, which is all a call needs.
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

/// @notice One allowlisted pair token. No range is stored: a stored range goes stale as the pair's price
///         against ETH moves, and launches on that pair would then start at a different ETH value from
///         ETH launches. Instead, every launch derives its range from the pair's 30-minute mean price
///         against WETH, read from `oraclePool`, so every launch, whatever its pair, starts at the same
///         ETH value as an ETH launch (within one tick spacing) and is fully bought at the same ETH value.
/// @dev Native ETH (the zero address) has no oracle pool and a minimum of zero: it uses the factory's
///      constant ETH range. Every other pair names a Uniswap V3 pool whose two tokens are exactly the
///      pair and WETH, deployed by the chain's Uniswap V3 factory (LaunchFactoryV2 checks both), and the
///      in-range liquidity that pool must have, at least, for its price to be trusted at a launch
///      (`minOracleLiquidity`, in the pool's own liquidity units).
struct PairConfig {
    bool enabled;
    uint8 decimals;
    int24 tickSpacing;
    address oraclePool;
    uint128 minOracleLiquidity;
}

/// @notice Everything a creator chooses for a launch.
/// @dev `stealthMinutes` is a display preference for the Ignition X site only: the site leaves the token out
///      of its lists until `launchTs + stealthMinutes` (a direct link still works). The contracts do
///      nothing with it beyond checking its bound and emitting it, and it cannot hide anything on-chain:
///      the token, the pool and every event are public from the launch block.
struct LaunchParams {
    string name;
    string symbol;
    Currency pair;
    Dest baseDest;
    uint16 creatorTaxBps;
    Dest taxDest;
    uint16 stealthMinutes;
    address[] whitelist;
    uint256 firstBuyAmount;
    uint256 minTokensOut;
    TokenInfo info;
}

/// @notice What IgnitionXHook checks when it is wired: the factory must name it as its hook and the same
///         escrow, since the factory's staking pools and vaults only accept payouts from that escrow.
interface IIgnitionXFactory {
    function hook() external view returns (address);
    function escrow() external view returns (address);
}

/// @notice TokenDeployerV2, as the factory calls it.
interface ITokenDeployerV2 {
    function deployToken(string calldata name, string calldata symbol, TokenInfo calldata info, bytes32 salt)
        external
        returns (address token);
}
