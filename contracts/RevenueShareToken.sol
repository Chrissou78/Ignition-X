// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Checkpoints} from "@openzeppelin/contracts/utils/structs/Checkpoints.sol";
import {KYCVerifier} from "./KYCVerifier.sol";

/// @title RevenueShareToken
/// @notice Simplified port of Qwilon's core/RWASecurityToken.sol
///         (D:\Frontend\RWA-Experts) — a KYC-gated ERC20 representing
///         fractional ownership of one music campaign's revenue share.
/// @dev Deliberate departures from Qwilon's version, per the Music RWA
///      plan's scoping:
///        - Plain (non-upgradeable) ERC20 + AccessControl — one per
///          campaign, deployed with `new` by MusicCampaignFactory (like
///          LaunchToken), not a UUPS proxy.
///        - Inlines the min-KYC-level + restricted-country compliance
///          check directly rather than delegating to a separate
///          ModularCompliance module — MVP doesn't need per-campaign
///          swappable compliance rules.
///        - No mintForOffChainPayment (on-chain USDG investment only for
///          MVP, no fiat rail).
///        - Snapshot mechanism is hand-rolled on top of OZ's Checkpoints
///          library rather than inherited from ERC20Snapshot, which OZ
///          removed from the non-upgradeable "openzeppelin/contracts"
///          package in v5 (superseded there by ERC20Votes, which requires
///          each holder to call delegate() before their balance counts —
///          real UX friction this design avoids). Same external shape as
///          Qwilon's snapshot()/balanceOfAt()/totalSupplyAt()/
///          getCurrentSnapshotId(), so DividendDistributor.sol needs no
///          changes to call into it.
contract RevenueShareToken is ERC20, AccessControl {
    using Checkpoints for Checkpoints.Trace256;

    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    bytes32 public constant AGENT_ROLE = keccak256("AGENT_ROLE");
    bytes32 public constant SNAPSHOT_ROLE = keccak256("SNAPSHOT_ROLE");
    bytes32 public constant RECOVERY_ROLE = keccak256("RECOVERY_ROLE");

    KYCVerifier public immutable kycVerifier;
    uint8 public minKYCLevel = 1; // LEVEL_INVESTOR by default — holding/trading requires at least Investor-tier KYC
    uint256 public constant KYC_CACHE_VALIDITY = 1 hours; // matches Qwilon's default

    // Same four restricted codes RWASecurityToken.sol hardcodes at init —
    // ISO 3166-1 numeric (North Korea, Iran, Syria, Cuba).
    mapping(uint16 => bool) public restrictedCountries;

    struct CachedKYC {
        uint8 level;
        uint16 countryCode;
        uint256 expiry;
        uint256 cachedAt;
    }
    mapping(address => CachedKYC) public kycCache;

    mapping(address => bool) public frozen;
    mapping(address => uint256) public frozenTokens;

    // --- Balance/supply checkpoints (hand-rolled snapshot, see contract doc) ---
    mapping(address => Checkpoints.Trace256) private _balanceCheckpoints;
    Checkpoints.Trace256 private _totalSupplyCheckpoints;
    uint256 private _currentSnapshotId;
    mapping(uint256 => uint256) public snapshotBlock;

    event KYCCached(address indexed wallet, uint8 level, uint16 countryCode);
    event AddressFrozen(address indexed wallet, bool frozen);
    event TokensFrozen(address indexed wallet, uint256 amount);
    event TokensUnfrozen(address indexed wallet, uint256 amount);
    event ForcedTransfer(address indexed from, address indexed to, uint256 amount);
    event RecoveryExecuted(address indexed lostWallet, address indexed newWallet);
    event SnapshotTaken(uint256 indexed id, uint256 blockNumber);
    event MinKYCLevelUpdated(uint8 newLevel);

    error KYCNotVerified();
    error AddressIsFrozen();
    error InsufficientUnfrozenBalance();
    error CountryRestricted();
    error InvalidSignature();
    error ProofExpired();
    error ZeroAddress();

    constructor(
        string memory name_,
        string memory symbol_,
        address _kycVerifier,
        address _admin,
        address _minter
    ) ERC20(name_, symbol_) {
        if (_kycVerifier == address(0) || _admin == address(0) || _minter == address(0)) revert ZeroAddress();
        // KYCVerifier has a `receive() payable` fallback, so casting a
        // plain `address` to it requires going through `address payable`
        // first — this contract never actually sends it ETH, the cast is
        // purely to call its view functions.
        kycVerifier = KYCVerifier(payable(_kycVerifier));

        _grantRole(DEFAULT_ADMIN_ROLE, _admin);
        _grantRole(AGENT_ROLE, _admin);
        _grantRole(SNAPSHOT_ROLE, _admin);
        _grantRole(RECOVERY_ROLE, _admin);
        _grantRole(MINTER_ROLE, _minter);

        restrictedCountries[408] = true; // North Korea
        restrictedCountries[364] = true; // Iran
        restrictedCountries[760] = true; // Syria
        restrictedCountries[192] = true; // Cuba
    }

    // --- KYC caching (same cache-then-use pattern as Qwilon's version) ---

    function cacheKYC(address wallet, uint8 level, uint16 countryCode, uint256 expiry, bytes calldata signature) external {
        if (!kycVerifier.verify(wallet, level, countryCode, expiry, signature)) revert InvalidSignature();
        if (expiry < block.timestamp) revert ProofExpired();
        kycCache[wallet] = CachedKYC(level, countryCode, expiry, block.timestamp);
        emit KYCCached(wallet, level, countryCode);
    }

    function hasValidKYC(address wallet) public view returns (bool) {
        CachedKYC memory c = kycCache[wallet];
        if (c.cachedAt == 0) return false;
        if (block.timestamp > c.cachedAt + KYC_CACHE_VALIDITY) return false;
        if (block.timestamp > c.expiry) return false;
        if (c.level < minKYCLevel) return false;
        if (restrictedCountries[c.countryCode]) return false;
        return true;
    }

    // --- Minting (MusicRevenueSale only) ---

    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }

    // --- Transfer restrictions ---
    //
    // The compliance gate lives in the PUBLIC transfer()/transferFrom()
    // overrides below, not in _update() itself — _update is also the path
    // mint/burn/forcedTransfer/recoveryAddress all funnel through, and
    // forcedTransfer in particular exists specifically to move tokens OUT
    // of a frozen/restricted `from` address under a legal order (Qwilon's
    // exact design intent) — it would defeat its own purpose if it were
    // subject to the same frozen/KYC-on-`from` checks a normal transfer is.
    // _update() itself only ever does the checkpoint bookkeeping, which
    // must apply universally (mints, burns, forced transfers included).

    function transfer(address to, uint256 value) public override returns (bool) {
        _checkTransferAllowed(msg.sender, to, value);
        return super.transfer(to, value);
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        _checkTransferAllowed(from, to, value);
        return super.transferFrom(from, to, value);
    }

    function _checkTransferAllowed(address from, address to, uint256 value) internal view {
        if (frozen[from]) revert AddressIsFrozen();
        if (frozen[to]) revert AddressIsFrozen();
        if (value > balanceOf(from) - frozenTokens[from]) revert InsufficientUnfrozenBalance();
        if (!hasValidKYC(from)) revert KYCNotVerified();
        if (!hasValidKYC(to)) revert KYCNotVerified();
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);

        // Record post-transfer balances/supply at the current block for
        // any future balanceOfAt/totalSupplyAt lookup — mirrors exactly
        // what OZ's removed ERC20Snapshot did on every _beforeTokenTransfer.
        if (from != address(0)) _balanceCheckpoints[from].push(block.number, balanceOf(from));
        if (to != address(0)) _balanceCheckpoints[to].push(block.number, balanceOf(to));
        _totalSupplyCheckpoints.push(block.number, totalSupply());
    }

    // --- Freeze (AGENT_ROLE) ---

    function setAddressFrozen(address wallet, bool isFrozen) external onlyRole(AGENT_ROLE) {
        frozen[wallet] = isFrozen;
        emit AddressFrozen(wallet, isFrozen);
    }

    function freezePartialTokens(address wallet, uint256 amount) external onlyRole(AGENT_ROLE) {
        frozenTokens[wallet] += amount;
        emit TokensFrozen(wallet, amount);
    }

    function unfreezePartialTokens(address wallet, uint256 amount) external onlyRole(AGENT_ROLE) {
        frozenTokens[wallet] = frozenTokens[wallet] > amount ? frozenTokens[wallet] - amount : 0;
        emit TokensUnfrozen(wallet, amount);
    }

    // --- Legal-order mechanisms (AGENT_ROLE / RECOVERY_ROLE) ---

    function forcedTransfer(address from, address to, uint256 amount) external onlyRole(AGENT_ROLE) {
        if (!hasValidKYC(to)) revert KYCNotVerified();
        _update(from, to, amount);
        emit ForcedTransfer(from, to, amount);
    }

    function recoveryAddress(address lostWallet, address newWallet) external onlyRole(RECOVERY_ROLE) {
        if (!hasValidKYC(newWallet)) revert KYCNotVerified();
        uint256 balance = balanceOf(lostWallet);
        uint256 frozenAmount = frozenTokens[lostWallet];
        frozenTokens[lostWallet] = 0;
        frozenTokens[newWallet] += frozenAmount;
        if (balance > 0) _update(lostWallet, newWallet, balance);
        emit RecoveryExecuted(lostWallet, newWallet);
    }

    // --- Snapshot (SNAPSHOT_ROLE) ---

    function snapshot() external onlyRole(SNAPSHOT_ROLE) returns (uint256) {
        _currentSnapshotId++;
        snapshotBlock[_currentSnapshotId] = block.number;
        emit SnapshotTaken(_currentSnapshotId, block.number);
        return _currentSnapshotId;
    }

    function getCurrentSnapshotId() external view returns (uint256) {
        return _currentSnapshotId;
    }

    function balanceOfAt(address account, uint256 snapshotId) external view returns (uint256) {
        uint256 blockNum = snapshotBlock[snapshotId];
        return _balanceCheckpoints[account].upperLookupRecent(blockNum);
    }

    function totalSupplyAt(uint256 snapshotId) external view returns (uint256) {
        uint256 blockNum = snapshotBlock[snapshotId];
        return _totalSupplyCheckpoints.upperLookupRecent(blockNum);
    }

    // --- Admin ---

    function setMinKYCLevel(uint8 newLevel) external onlyRole(DEFAULT_ADMIN_ROLE) {
        minKYCLevel = newLevel;
        emit MinKYCLevelUpdated(newLevel);
    }

    function setRestrictedCountry(uint16 countryCode, bool restricted) external onlyRole(DEFAULT_ADMIN_ROLE) {
        restrictedCountries[countryCode] = restricted;
    }
}
