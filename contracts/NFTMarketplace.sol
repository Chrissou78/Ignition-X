// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";

/// @title NFTMarketplace
/// @notice Single global marketplace shared by every collection (mirrors
///         FeeLocker's "one shared contract, many registered entities"
///         shape) rather than one marketplace per collection — cheaper,
///         simpler indexing, one place to admin fees. Accepts any ERC-721,
///         not just LaunchNFT clones, so future non-launchpad collections
///         work here too. The NFT stays in the seller's wallet until sale
///         (standard approve-based marketplace UX), not escrowed the way
///         FeeLocker custodies LP positions.
contract NFTMarketplace is Ownable2Step, ReentrancyGuard, IERC721Receiver {
    struct Listing {
        address seller;
        address nftContract;
        uint256 tokenId;
        uint256 price; // wei
        bool active;
    }

    struct Offer {
        address buyer;
        address nftContract;
        uint256 tokenId;
        uint256 amount; // wei, escrowed by this contract until accept/cancel
        uint256 expiresAt;
    }

    uint16 public constant BPS_DENOMINATOR = 10000;
    uint16 public constant MAX_PLATFORM_FEE_BPS = 1000; // 10% cap enforced on-chain
    uint16 public platformFeeBps = 250; // 2.5% flat platform cut on sale — no burn/staking leg (no analog for a 1-of-1 asset)
    address public platformRecipient;

    uint256 public nextListingId;
    uint256 public nextOfferId;
    mapping(uint256 => Listing) public listings;
    mapping(uint256 => Offer) public offers;
    mapping(bytes32 => uint256) public activeListingOf; // keccak(nftContract, tokenId) -> listingId (0 = none)

    event Listed(uint256 indexed listingId, address indexed nftContract, uint256 indexed tokenId, address seller, uint256 price);
    event ListingCancelled(uint256 indexed listingId);
    event Sold(uint256 indexed listingId, address indexed buyer, uint256 price, uint256 royaltyPaid, uint256 platformFeePaid);
    event OfferMade(uint256 indexed offerId, address indexed nftContract, uint256 indexed tokenId, address buyer, uint256 amount, uint256 expiresAt);
    event OfferCancelled(uint256 indexed offerId);
    event OfferAccepted(uint256 indexed offerId, address indexed seller, uint256 amount);

    error NotOwner();
    error NotApproved();
    error AlreadyListed();
    error ListingNotActive();
    error IncorrectPayment();
    error OfferExpired();
    error NotSeller();
    error NotBuyer();
    error ZeroAddress();
    error ZeroPrice();
    error FeeTooHigh();
    error TransferFailed();
    error InvalidExpiry();
    error RoyaltyExceedsPrice();

    constructor(address _admin, address _platformRecipient) Ownable(_admin) {
        if (_platformRecipient == address(0)) revert ZeroAddress();
        platformRecipient = _platformRecipient;
    }

    function _key(address nftContract, uint256 tokenId) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(nftContract, tokenId));
    }

    /// @notice Requires prior ERC721.approve(marketplace, tokenId) or
    ///         setApprovalForAll first.
    function list(address nftContract, uint256 tokenId, uint256 price) external nonReentrant returns (uint256 listingId) {
        if (price == 0) revert ZeroPrice();
        if (IERC721(nftContract).ownerOf(tokenId) != msg.sender) revert NotOwner();
        if (
            IERC721(nftContract).getApproved(tokenId) != address(this) &&
            !IERC721(nftContract).isApprovedForAll(msg.sender, address(this))
        ) revert NotApproved();

        bytes32 key = _key(nftContract, tokenId);
        if (activeListingOf[key] != 0) revert AlreadyListed();

        listingId = ++nextListingId;
        listings[listingId] = Listing(msg.sender, nftContract, tokenId, price, true);
        activeListingOf[key] = listingId;
        emit Listed(listingId, nftContract, tokenId, msg.sender, price);
    }

    /// @notice Callable by the original lister, OR by whoever currently
    ///         holds the NFT — a listing left active after the token
    ///         changed hands off-marketplace (gift, another platform, a
    ///         direct wallet transfer) would otherwise stay stuck forever:
    ///         buy() already correctly rejects it (live ownerOf check), but
    ///         only the old seller could ever clear activeListingOf's slot,
    ///         permanently blocking the NEW owner from ever listing that
    ///         same token. Letting the current owner clear it too fixes
    ///         that without weakening anything — they can't touch anyone
    ///         else's listing, only one for a token they actually hold.
    function cancelListing(uint256 listingId) external {
        Listing storage l = listings[listingId];
        if (l.seller != msg.sender && IERC721(l.nftContract).ownerOf(l.tokenId) != msg.sender) revert NotSeller();
        l.active = false;
        delete activeListingOf[_key(l.nftContract, l.tokenId)];
        emit ListingCancelled(listingId);
    }

    /// @notice Re-checks current on-chain ownership at buy time, not just at
    ///         list time — the seller could have transferred the NFT
    ///         elsewhere since listing without cancelling; ownerOf() here is
    ///         the actual enforcement point, not the list-time check.
    function buy(uint256 listingId) external payable nonReentrant {
        Listing storage l = listings[listingId];
        if (!l.active) revert ListingNotActive();
        if (msg.value != l.price) revert IncorrectPayment();
        if (IERC721(l.nftContract).ownerOf(l.tokenId) != l.seller) revert NotOwner();

        l.active = false;
        delete activeListingOf[_key(l.nftContract, l.tokenId)];

        (uint256 royaltyAmt, address royaltyRecipient) = _royalty(l.nftContract, l.tokenId, l.price);
        uint256 platformCut = (l.price * platformFeeBps) / BPS_DENOMINATOR;
        uint256 sellerProceeds = l.price - royaltyAmt - platformCut;

        IERC721(l.nftContract).safeTransferFrom(l.seller, msg.sender, l.tokenId);
        if (royaltyAmt > 0) _pay(royaltyRecipient, royaltyAmt);
        if (platformCut > 0) _pay(platformRecipient, platformCut);
        _pay(l.seller, sellerProceeds);

        emit Sold(listingId, msg.sender, l.price, royaltyAmt, platformCut);
    }

    function makeOffer(address nftContract, uint256 tokenId, uint256 expiresAt) external payable returns (uint256 offerId) {
        if (msg.value == 0) revert ZeroPrice();
        if (expiresAt <= block.timestamp) revert InvalidExpiry();
        offerId = ++nextOfferId;
        offers[offerId] = Offer(msg.sender, nftContract, tokenId, msg.value, expiresAt);
        emit OfferMade(offerId, nftContract, tokenId, msg.sender, msg.value, expiresAt);
    }

    function cancelOffer(uint256 offerId) external nonReentrant {
        Offer storage o = offers[offerId];
        if (o.buyer != msg.sender) revert NotBuyer();
        uint256 refund = o.amount;
        delete offers[offerId];
        _pay(msg.sender, refund);
        emit OfferCancelled(offerId);
    }

    /// @notice Seller must currently own + have approved this contract; same
    ///         royalty/platform-fee split as buy().
    function acceptOffer(uint256 offerId) external nonReentrant {
        Offer storage o = offers[offerId];
        if (o.buyer == address(0)) revert NotBuyer();
        if (block.timestamp > o.expiresAt) revert OfferExpired();
        if (IERC721(o.nftContract).ownerOf(o.tokenId) != msg.sender) revert NotOwner();
        if (
            IERC721(o.nftContract).getApproved(o.tokenId) != address(this) &&
            !IERC721(o.nftContract).isApprovedForAll(msg.sender, address(this))
        ) revert NotApproved();

        uint256 amount = o.amount;
        (uint256 royaltyAmt, address royaltyRecipient) = _royalty(o.nftContract, o.tokenId, amount);
        uint256 platformCut = (amount * platformFeeBps) / BPS_DENOMINATOR;
        uint256 sellerProceeds = amount - royaltyAmt - platformCut;

        address buyer = o.buyer;
        address nftContract = o.nftContract;
        uint256 tokenId = o.tokenId;
        delete offers[offerId];

        // Cancel any active listing for this token — it's about to change
        // owner via the accepted offer, so a stale listing would otherwise
        // point at a token the old owner no longer holds.
        uint256 staleListingId = activeListingOf[_key(nftContract, tokenId)];
        if (staleListingId != 0) {
            listings[staleListingId].active = false;
            delete activeListingOf[_key(nftContract, tokenId)];
        }

        IERC721(nftContract).safeTransferFrom(msg.sender, buyer, tokenId);
        if (royaltyAmt > 0) _pay(royaltyRecipient, royaltyAmt);
        if (platformCut > 0) _pay(platformRecipient, platformCut);
        _pay(msg.sender, sellerProceeds);

        emit OfferAccepted(offerId, msg.sender, amount);
    }

    /// @dev `list()` accepts ANY ERC-721, so royaltyInfo here is untrusted
    ///      third-party code — a collection can report a royalty larger
    ///      than the sale price itself. Left unchecked that underflows
    ///      `price - royaltyAmt - platformCut` into a bare arithmetic
    ///      panic; RoyaltyExceedsPrice says what actually went wrong.
    ///      Deliberately reverts rather than silently capping the royalty:
    ///      quietly underpaying a creator's stated royalty is worse than
    ///      refusing the trade. LaunchNFT's own royalties are capped at
    ///      MAX_ROYALTY_BPS (10%) at creation, so this only ever trips on
    ///      externally-minted collections.
    function _royalty(address nftContract, uint256 tokenId, uint256 price) internal view returns (uint256, address) {
        try IERC2981(nftContract).royaltyInfo(tokenId, price) returns (address recipient, uint256 amount) {
            if (recipient == address(0)) return (0, address(0));
            // Reverts from THIS block propagate normally — Solidity's catch
            // only covers the external call itself, not the success body.
            if (amount + (price * platformFeeBps) / BPS_DENOMINATOR > price) revert RoyaltyExceedsPrice();
            return (amount, recipient);
        } catch {
            return (0, address(0));
        }
    }

    function _pay(address to, uint256 amount) internal {
        (bool ok, ) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // --- Admin ---

    function setPlatformFeeBps(uint16 bps) external onlyOwner {
        if (bps > MAX_PLATFORM_FEE_BPS) revert FeeTooHigh();
        platformFeeBps = bps;
    }

    function setPlatformRecipient(address r) external onlyOwner {
        if (r == address(0)) revert ZeroAddress();
        platformRecipient = r;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }
}
