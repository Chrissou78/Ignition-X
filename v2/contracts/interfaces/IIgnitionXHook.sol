// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

/// @notice Where a launch's base-destination share or creator tax is paid out. `Burn` means the
///         pair tokens are used for a buy-back of the launched token, which is then burned.
enum Dest {
    Stakers,
    Creator,
    Burn
}

/// @notice The two per-launch pair-token ledgers. The platform's 0.5% share and every snipe-tax
///         proceed are not per launch: they accrue to `platformOwed[currency]` instead.
enum Bucket {
    BaseDest,
    Tax
}

/// @notice Everything the hook needs to know about one launch, written once by the factory before
///         the pool is initialised. Only `cto` may change it afterwards, and only in one direction.
struct PoolConfig {
    bool tokenIsCurrency0;
    uint40 launchTs;
    uint16 creatorTaxBps;
    Dest baseDest;
    Dest taxDest;
    bool ctoDone;
    address creator;
    address stakingPool;
    address creatorVault;
}

/// @title IIgnitionXHook
/// @notice The single shared, non-upgradeable Uniswap V4 hook behind every Ignition X V2 pool.
interface IIgnitionXHook {
    error NotDeployer();
    error NotFactory();
    error NotEscrow();
    error NotWired();
    error AlreadyWired();
    error ZeroAddress();
    error BadWiring();
    error NotRegistered();
    error AlreadyRegistered();
    error BadPoolKey();
    error InvalidConfig();
    error BadLaunchTs();
    error BadTokenSide();
    error MissingDestination();
    error InvalidWhitelistEntry();
    error AlreadySeeded();
    error CreatorTaxTooHigh();
    error WhitelistTooLong();
    error LaunchBuyAlreadyArmed();
    error LiquidityLocked();
    error PartialFillUnsupported();
    error ExactOutputDisabledDuringSnipe();
    error CtoAlreadyDone();
    error RenounceDisabled();

    event Wired(address indexed factory, address indexed escrow);
    event RouterSet(address indexed router, bool allowed);
    event LaunchBuyArmed(PoolId indexed id);
    event PoolRegistered(
        PoolId indexed id, address indexed token, Currency pair, uint16 creatorTaxBps, Dest baseDest, Dest taxDest
    );
    event WhitelistSet(PoolId indexed id, address[] wallets);
    event FeeTaken(PoolId indexed id, uint256 platform, uint256 baseDest, uint256 tax);
    event SnipeTaxTaken(PoolId indexed id, address indexed buyer, uint256 tokens);
    event Cto(PoolId indexed id);

    /// @notice One-shot wiring of the factory and the fee escrow, callable only by the deployer.
    function initialize(address factory, address escrow) external;

    /// @notice Record a launch's configuration and whitelist. Factory only, once per pool, before
    ///         the pool is initialised (initialisation of an unregistered pool reverts).
    function registerPool(PoolKey calldata key, PoolConfig calldata cfg, address[] calldata whitelist) external;

    /// @notice Arm the launch-buy exemption: exactly one exact-in buy by the factory at `launchTs`
    ///         escapes the snipe tax (the base fee and creator tax still apply). Factory only.
    function armLaunchBuy(PoolId id) external;

    function config(PoolId id) external view returns (PoolConfig memory);
    function poolKey(PoolId id) external view returns (PoolKey memory);
    function isWhitelisted(PoolId id, address wallet) external view returns (bool);
    function owed(PoolId id, Bucket b) external view returns (uint256);
    function platformOwed(Currency c) external view returns (uint256);

    /// @notice Escrow only: return a per-launch ledger and zero it.
    function consume(PoolId id, Bucket b) external returns (uint256);

    /// @notice Escrow only: return the platform ledger for a currency and zero it.
    function consumePlatform(Currency c) external returns (uint256);

    /// @notice Owner only: allow or disallow a router whose `msgSender()` is trusted to name the buyer.
    function setRouter(address router, bool allowed) external;

    /// @notice Owner only, one way: send both of a launch's destinations to its stakers from now on.
    ///         Calls the escrow's `flushForCto` first, so fees accrued before the switch stay with the
    ///         destinations they accrued under.
    function cto(PoolId id) external;
}
