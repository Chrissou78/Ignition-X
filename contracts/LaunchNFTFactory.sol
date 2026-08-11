// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

import {LaunchNFT, NFTLauncherTypes} from "./LaunchNFT.sol";

/// @title LaunchNFTFactory
/// @notice Deploys EIP-1167 minimal-proxy clones of a single LaunchNFT
///         implementation, one per collection. Mirrors LaunchFactory's
///         anti-spam/server-side-deployer-overwrite shape, but does NOT need
///         LaunchFactory's CREATE2 salt-retry loop (MAX_SALT_ATTEMPTS) — that
///         exists there only to dodge Uniswap-pool-address collisions, which
///         has no equivalent hazard for a clone (nothing external needs to
///         predict a collection's address in advance).
contract LaunchNFTFactory is Ownable2Step, ReentrancyGuard {
    using Clones for address;

    address public immutable nftImplementation; // the one LaunchNFT logic contract, cloned per collection
    address public platformRecipient;

    uint256 public collectionCreationFee = 0 ether; // anti-spam, mirrors LaunchFactory.launchFee
    uint256 public launchCooldown = 1 hours; // mirrors LaunchFactory.launchCooldown
    uint256 public minWalletBalance = 0.02 ether;
    uint16 public constant MAX_ROYALTY_BPS = 1000; // 10% cap enforced on-chain, not just documented
    uint16 public platformMintFeeBps; // optional platform cut of mint proceeds, default 0 (creator gets 100% minus gas)

    mapping(address => uint256) public lastLaunchAt;
    mapping(bytes32 => bool) public nameTaken; // keccak(name, symbol) — collection name/symbol uniqueness, mirrors tickerTaken
    mapping(address => address) public collectionMintProceedsRecipient; // collection -> creator wallet

    event CollectionLaunched(
        address indexed collection,
        address indexed creator,
        string name,
        string symbol,
        uint256 maxSupply,
        uint256 mintPrice
    );
    // Separate from CollectionLaunched so the existing event's signature (and
    // therefore every indexer already decoding it) stays untouched.
    event CollectionMintMode(address indexed collection, uint8 mintMode);
    event MintProceedsForwarded(address indexed collection, address indexed to, uint256 amount);
    event PlatformMintFeeForwarded(address indexed collection, uint256 amount);
    event CreationFeeForwarded(address indexed payer, uint256 amount);

    error InsufficientValue();
    error RoyaltyTooHigh();
    error NotACollection();
    error CooldownActive(uint256 availableAt);
    error InsufficientWalletBalance();
    error NameTaken();
    error ZeroAddress();
    error FeeTooHigh();
    error TransferFailed();

    constructor(address _nftImplementation, address _admin, address _platformRecipient) Ownable(_admin) {
        if (_nftImplementation == address(0) || _platformRecipient == address(0)) revert ZeroAddress();
        nftImplementation = _nftImplementation;
        platformRecipient = _platformRecipient;
    }

    function createCollection(
        string calldata name,
        string calldata symbol,
        uint256 maxSupply,
        uint256 mintPrice,
        uint256 maxPerWallet,
        NFTLauncherTypes.CollectionInfo calldata info,
        LaunchNFT.MintMode mintMode
    ) external payable nonReentrant returns (address collection) {
        _enforceAntiSpam(name, symbol);
        if (msg.value < collectionCreationFee) revert InsufficientValue();
        if (info.royaltyBps > MAX_ROYALTY_BPS) revert RoyaltyTooHigh();

        // Forwarded immediately, same as receiveMintProceeds — this contract
        // never custodies ETH between transactions, so there's no balance
        // that could ever get stuck here needing a separate rescue function.
        if (msg.value > 0) {
            (bool sent, ) = payable(platformRecipient).call{value: msg.value}("");
            if (!sent) revert TransferFailed();
            emit CreationFeeForwarded(msg.sender, msg.value);
        }

        NFTLauncherTypes.CollectionInfo memory safeInfo = info;
        safeInfo.deployer = msg.sender; // server-side overwrite, never trust the client — same fix as LaunchFactory.createToken

        // Deliberately NOT salted with block.prevrandao (unlike LaunchFactory's
        // salt-retry loop, which needs per-attempt freshness to search for an
        // address with no pre-existing Uniswap pool) — a per-block-changing
        // salt would make predictCollectionAddress's whole purpose (letting
        // off-chain tooling know the address BEFORE this tx lands) impossible,
        // since prevrandao at prediction time can never match prevrandao in
        // whatever future block this tx actually mines in. name+symbol
        // uniqueness is already enforced by nameTaken above, so there's no
        // collision risk this salt needs to guard against either.
        bytes32 salt = _salt(msg.sender, name, symbol);
        collection = nftImplementation.cloneDeterministic(salt);
        LaunchNFT(collection).initialize(name, symbol, maxSupply, mintPrice, maxPerWallet, safeInfo, mintMode);

        collectionMintProceedsRecipient[collection] = msg.sender;
        emit CollectionLaunched(collection, msg.sender, name, symbol, maxSupply, mintPrice);
        emit CollectionMintMode(collection, uint8(mintMode));
    }

    /// @notice Called by a LaunchNFT clone's mint() to forward ETH — takes
    ///         the factory's configured platform cut, forwards the rest to
    ///         the collection's creator. Mirrors FeeLocker's platform/staking
    ///         split shape, simplified to platform/creator only since there's
    ///         no per-collection staking pool for a non-fungible asset.
    function receiveMintProceeds(address collection) external payable {
        if (msg.sender != collection) revert NotACollection();
        // Beyond "the caller IS the address it claims to be" above, this
        // also has to actually be a collection THIS factory created —
        // otherwise a stray or direct call here (bypassing LaunchNFT.mint's
        // normal path) would look up an unregistered collection's proceeds
        // recipient as address(0) and silently burn the creator-cut portion
        // there instead of reverting.
        if (collectionMintProceedsRecipient[collection] == address(0)) revert NotACollection();
        uint256 platformCut = (msg.value * platformMintFeeBps) / 10000;
        uint256 creatorCut = msg.value - platformCut;

        if (platformCut > 0) {
            (bool okPlatform, ) = payable(platformRecipient).call{value: platformCut}("");
            if (!okPlatform) revert TransferFailed();
            emit PlatformMintFeeForwarded(collection, platformCut);
        }

        address to = collectionMintProceedsRecipient[collection];
        (bool okCreator, ) = payable(to).call{value: creatorCut}("");
        if (!okCreator) revert TransferFailed();
        emit MintProceedsForwarded(collection, to, creatorCut);
    }

    function _enforceAntiSpam(string calldata name, string calldata symbol) internal {
        if (msg.sender.balance < minWalletBalance) revert InsufficientWalletBalance();

        uint256 nextAvailable = lastLaunchAt[msg.sender] + launchCooldown;
        if (block.timestamp < nextAvailable) revert CooldownActive(nextAvailable);
        lastLaunchAt[msg.sender] = block.timestamp;

        // abi.encode, NOT encodePacked — packed-encoding two dynamic
        // strings is ambiguous ("ab"+"c" and "a"+"bc" produce identical
        // bytes), which would let one collection's name/symbol pair
        // squat an unrelated pair's uniqueness slot and CREATE2 salt.
        bytes32 key = keccak256(abi.encode(name, symbol));
        if (nameTaken[key]) revert NameTaken();
        nameTaken[key] = true;
    }

    // --- Admin setters, mirroring LaunchFactory's pass-through gateway pattern ---

    function setPlatformRecipient(address r) external onlyOwner {
        if (r == address(0)) revert ZeroAddress();
        platformRecipient = r;
    }

    function setCollectionCreationFee(uint256 fee) external onlyOwner {
        collectionCreationFee = fee;
    }

    function setPlatformMintFeeBps(uint16 bps) external onlyOwner {
        if (bps > 2000) revert FeeTooHigh();
        platformMintFeeBps = bps;
    }

    function setLaunchCooldown(uint256 c) external onlyOwner {
        if (c > 1 days) revert FeeTooHigh();
        launchCooldown = c;
    }

    function setMinWalletBalance(uint256 amount) external onlyOwner {
        minWalletBalance = amount;
    }

    /// @notice Predicts a collection's clone address for a given creator/name/
    ///         symbol combination before it's actually created — useful for
    ///         off-chain tooling, mirrors _predictTokenAddress's purpose in
    ///         LaunchFactory (though that one is used internally for the
    ///         salt-retry loop; here it's purely an external convenience view
    ///         since clones have no collision hazard to retry against).
    function predictCollectionAddress(address creator, string calldata name, string calldata symbol) external view returns (address) {
        return nftImplementation.predictDeterministicAddress(_salt(creator, name, symbol), address(this));
    }

    /// @dev Single source of truth for the CREATE2 salt, so createCollection
    ///      and predictCollectionAddress can never drift apart. abi.encode
    ///      for the same ambiguity reason as _enforceAntiSpam's nameTaken key.
    function _salt(address creator, string calldata name, string calldata symbol) internal pure returns (bytes32) {
        return keccak256(abi.encode(creator, name, symbol));
    }
}
