// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ERC721Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC721/ERC721Upgradeable.sol";
import {ERC721BurnableUpgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC721/extensions/ERC721BurnableUpgradeable.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

library NFTLauncherTypes {
    struct CollectionInfo {
        address deployer; // server-overwritten by the factory, never trusted from the client
        string baseURI; // ipfs://<cid>/ or gateway URL; tokenURI = baseURI + tokenId + ".json"
        string coverImage; // collection card art (logo-equivalent)
        string description;
        uint96 royaltyBps; // EIP-2981, 0 = no royalty, capped at MAX_ROYALTY_BPS by the factory at creation
    }
}

interface ILaunchNFTFactory {
    function receiveMintProceeds(address collection) external payable;
}

/// @title LaunchNFT
/// @notice Fixed-price-mint ERC721 collection, deployed as an EIP-1167
///         minimal-proxy clone by LaunchNFTFactory (not `new` — collections
///         are expected to be created far more often than fungible-token
///         launches, and a clone deploy costs ~45k gas vs. ~2M+ for a full
///         contract deploy). Supports both 1/1 drops (maxSupply = 1) and
///         multi-edition collections under one contract.
/// @dev Uses OZ's upgradeable ERC721 + Initializable in place of a
///      constructor, since clones share the implementation's bytecode but
///      not its storage — the real "constructor" for every clone is
///      initialize(), called by the factory in the same transaction as the
///      clone deploy so there is no front-running window between the two.
contract LaunchNFT is Initializable, ERC721Upgradeable, ERC721BurnableUpgradeable, IERC2981 {
    /// @notice How token ids are handed out.
    ///  Ordered — 0,1,2… in mint order. The original behaviour.
    ///  Random  — a random id from the remaining pool per mint.
    ///  Premint — public minting is closed; the creator mints the whole
    ///            supply to themselves up front (see premint) and sells via
    ///            the marketplace instead of a mint page.
    enum MintMode { Ordered, Random, Premint }

    MintMode public mintMode;

    /// @dev Lazy Fisher-Yates pool for Random mode, storing value+1 so that
    ///      an untouched slot (0) means "this slot still holds its own
    ///      index" — which lets a 10k-id pool exist without ever being
    ///      written out in full.
    mapping(uint256 => uint256) private _idPool;

    address public factory;
    uint256 public maxSupply;
    uint256 public mintPrice; // wei, fixed for the life of the collection — no bonding curve
    uint256 public maxPerWallet; // 0 = unlimited
    uint256 public totalMinted;

    mapping(address => uint256) public mintedBy;

    NFTLauncherTypes.CollectionInfo private _info;

    /// @notice Once true, baseURI can never change again — the creator's
    ///         one-way commitment that the art/metadata is final. This is a
    ///         STRONGER guarantee than an immutable-from-birth baseURI: it
    ///         lets a wrong CID, a dead IPFS pin, or a pre-reveal
    ///         placeholder be corrected first, then locked forever.
    bool public metadataFrozen;

    event Minted(address indexed to, uint256 indexed tokenId, uint256 pricePaid);
    event BaseURIUpdated(string newBaseURI);
    event MetadataFrozen();

    error SoldOut();
    error WalletCapReached();
    error IncorrectPayment();
    error ZeroQuantity();
    error NotDeployer();
    error MetadataIsFrozen();
    error MintNotPublic();
    error PremintOnly();

    /// @dev Runs once, in the implementation contract's own "constructor"
    ///      context (never in any clone's storage) — required by the
    ///      clone/upgradeable pattern so the logic contract itself can never
    ///      be initialized/hijacked directly. Each individual clone still
    ///      needs its own initialize() call from the factory.
    constructor() {
        _disableInitializers();
    }

    /// @dev The real "constructor" for every clone.
    function initialize(
        string calldata name_,
        string calldata symbol_,
        uint256 maxSupply_,
        uint256 mintPrice_,
        uint256 maxPerWallet_,
        NFTLauncherTypes.CollectionInfo calldata info,
        MintMode mintMode_
    ) external initializer {
        __ERC721_init(name_, symbol_);
        factory = msg.sender;
        maxSupply = maxSupply_;
        mintPrice = mintPrice_;
        maxPerWallet = maxPerWallet_;
        mintMode = mintMode_;
        _info = info; // factory has already overwritten info.deployer server-side before calling this
    }

    /// @notice Public fixed-price mint. No allowlist/public-mint distinction,
    ///         no Dutch auction, no phased mint — a single public mint phase
    ///         for v1 (deferred features, not oversights).
    function mint(uint256 quantity) external payable {
        // Premint collections have no public mint at all — the whole supply
        // is minted to the creator up front and changes hands on the
        // marketplace instead.
        if (mintMode == MintMode.Premint) revert MintNotPublic();
        if (quantity == 0) revert ZeroQuantity();
        if (totalMinted + quantity > maxSupply) revert SoldOut();
        if (maxPerWallet > 0 && mintedBy[msg.sender] + quantity > maxPerWallet) revert WalletCapReached();
        if (msg.value != mintPrice * quantity) revert IncorrectPayment();

        mintedBy[msg.sender] += quantity;
        for (uint256 i = 0; i < quantity; i++) {
            uint256 tokenId = mintMode == MintMode.Random ? _drawRandomId() : totalMinted++;
            _safeMint(msg.sender, tokenId);
            emit Minted(msg.sender, tokenId, mintPrice);
        }

        // Forward mint proceeds through the factory so platform-fee-on-mint
        // (if any) is deducted in one place rather than duplicated per clone.
        if (msg.value > 0) {
            ILaunchNFTFactory(factory).receiveMintProceeds{value: msg.value}(address(this));
        }
    }

    /// @notice Premint mode only: the creator mints `quantity` of their own
    ///         collection to themselves, free (they're not buying their own
    ///         art), to then list on the marketplace. Batched rather than
    ///         all-in-initialize because a large supply can't be minted in
    ///         one transaction's gas budget — call it repeatedly until
    ///         totalMinted reaches maxSupply.
    /// @dev Ids are sequential here regardless of anything else: "random" is
    ///      about fairness between competing public minters, and there is no
    ///      competition when one wallet takes the entire supply.
    function premint(uint256 quantity) external {
        if (mintMode != MintMode.Premint) revert PremintOnly();
        if (msg.sender != _info.deployer) revert NotDeployer();
        if (quantity == 0) revert ZeroQuantity();
        if (totalMinted + quantity > maxSupply) revert SoldOut();

        mintedBy[msg.sender] += quantity;
        for (uint256 i = 0; i < quantity; i++) {
            uint256 tokenId = totalMinted++;
            _safeMint(msg.sender, tokenId);
            emit Minted(msg.sender, tokenId, 0);
        }
    }

    /// @dev Draws an unminted id uniformly from the remaining pool and
    ///      swap-removes it, so every id is handed out exactly once without
    ///      scanning or pre-writing the full range.
    ///
    ///      GAS CAVEAT, and it matters to callers: this path's cost is NOT
    ///      constant. The write below lands on a pool slot that may or may not
    ///      have been written before, and a first-time (zero -> nonzero) SSTORE
    ///      costs ~17k more gas than overwriting one. Measured on a 20-id
    ///      collection: 83.4k vs 100.5k per single mint. Since the slot drawn
    ///      depends on block.prevrandao, an eth_estimateGas taken against one
    ///      block can come back BELOW what the mint actually needs when it
    ///      lands in another — which is exactly how the first live test run
    ///      failed, out of gas, on its 5th mint. Anything calling mint() on a
    ///      Random-mode collection must send a gas limit based on the worst
    ///      case (see MINT_GAS_LIMIT in the collection page), not on a bare
    ///      estimate. Ordered and Premint modes are unaffected.
    ///
    ///      RANDOMNESS CAVEAT, accepted deliberately: block.prevrandao is
    ///      not unbiasable — the validator producing the block can influence
    ///      it, so in principle whoever builds the block a mint lands in can
    ///      fish for a preferred id. Making this properly unbiasable needs a
    ///      VRF or a commit-reveal scheme. This was chosen with that
    ///      trade-off understood; if rarity ever becomes valuable enough to
    ///      attack, the honest fix is a shuffled-reveal offset (one secured
    ///      value instead of one per mint), not more entropy sources here.
    function _drawRandomId() internal returns (uint256 id) {
        uint256 remaining = maxSupply - totalMinted;
        uint256 j = uint256(keccak256(abi.encodePacked(block.prevrandao, block.timestamp, msg.sender, totalMinted))) % remaining;
        id = _poolAt(j);
        // Move the pool's last live entry into the slot just vacated.
        _idPool[j] = _poolAt(remaining - 1) + 1;
        totalMinted++;
    }

    /// @dev value+1 encoding: 0 means "never written, so it's still its own index".
    function _poolAt(uint256 i) internal view returns (uint256) {
        uint256 v = _idPool[i];
        return v == 0 ? i : v - 1;
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return string.concat(_info.baseURI, Strings.toString(tokenId), ".json");
    }

    /// @notice Repoints the collection's metadata directory — the standard
    ///         delayed-reveal mechanic (mint against placeholder art, then
    ///         switch to the real CID), and the only way to recover from a
    ///         wrong CID or a dead IPFS pin. Creator-only, and permanently
    ///         disabled once freezeMetadata() is called.
    /// @dev Deliberately does NOT emit ERC-4906's MetadataUpdate — that
    ///      interface isn't declared in supportsInterface, and claiming it
    ///      via a bare event would be worse than not signalling at all.
    ///      Indexers key off BaseURIUpdated (see indexer.ts's NFT section).
    function setBaseURI(string calldata newBaseURI) external {
        if (msg.sender != _info.deployer) revert NotDeployer();
        if (metadataFrozen) revert MetadataIsFrozen();
        _info.baseURI = newBaseURI;
        emit BaseURIUpdated(newBaseURI);
    }

    /// @notice One-way. After this, setBaseURI reverts forever — the
    ///         creator can prove to holders that the art can never be
    ///         swapped out from under them.
    function freezeMetadata() external {
        if (msg.sender != _info.deployer) revert NotDeployer();
        if (metadataFrozen) revert MetadataIsFrozen();
        metadataFrozen = true;
        emit MetadataFrozen();
    }

    function getCollectionInfo() external view returns (NFTLauncherTypes.CollectionInfo memory) {
        return _info;
    }

    function deployer() external view returns (address) {
        return _info.deployer;
    }

    /// @inheritdoc IERC2981
    /// @dev Known limitation of the standard, not a bug in this design: no
    ///      ERC721 hook can force royalty payment on a peer-to-peer transfer
    ///      that happens outside NFTMarketplace — royaltyInfo() is only ever
    ///      consulted by a marketplace that chooses to honor it.
    function royaltyInfo(uint256, uint256 salePrice) external view returns (address receiver, uint256 amount) {
        return (_info.deployer, (salePrice * _info.royaltyBps) / 10000);
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721Upgradeable, IERC165) returns (bool) {
        return interfaceId == type(IERC2981).interfaceId || super.supportsInterface(interfaceId);
    }
}
