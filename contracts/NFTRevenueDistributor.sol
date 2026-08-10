// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

interface ILaunchNFT {
    function totalMinted() external view returns (uint256);
}

/// @title NFTRevenueDistributor
/// @notice One shared contract for every LaunchNFT collection (mirrors
///         NFTMarketplace/LaunchNFTFactory's "one shared contract, many
///         registered entities" shape, not one instance per collection the
///         way DividendDistributor is per RevenueShareToken) — lets anyone
///         deposit a reward round (native ETH or any ERC-20) for a
///         collection's holders, split equally across every minted tokenId,
///         each claimable exactly once by whoever holds that tokenId.
/// @dev Deliberately NOT restricted to the collection's own deployer —
///      permissionless funding means a creator, the platform, or an
///      unrelated sponsor can all reward a collection's holders the same
///      way. This can never be used to steal from other users: a
///      distribution's funds only ever pay out to actual token holders (or
///      back to whoever deposited it, on cancel/expiry) — misconfiguring
///      the split (a wrong `totalSupply` reading, an odd token) only ever
///      misallocates the DEPOSITOR'S OWN money, never anyone else's.
/// @dev Known, accepted limitation — BURNED tokens still count toward the
///      split. LaunchNFT is ERC721Burnable and `totalMinted` is a
///      monotonic counter that doesn't decrease on burn, so a collection
///      with 10 minted / 3 burned splits 10 ways, and those 3 shares are
///      simply unclaimable (ownerOf reverts) until the depositor reclaims
///      them after expiry. Fixing it properly needs a live-supply counter
///      on LaunchNFT itself; not worth changing the token contract for a
///      case that costs nobody their principal.
/// @dev Per-tokenId claim tracking, not per-holder-at-snapshot-time: a
///      distribution's share for a given tokenId can be claimed exactly
///      once, by whoever holds it WHEN they call claim() — not
///      specifically whoever held it the moment the distribution was
///      created. An unclaimed share simply travels with the NFT to its
///      next holder, the same way accrued-but-unclaimed value travels with
///      a bond or a coupon. This avoids needing a full ownership-snapshot
///      pass over every tokenId at creation time (LaunchNFT has no
///      ERC721Snapshot-equivalent, and OpenZeppelin doesn't ship one), so
///      distribution creation stays O(1) regardless of collection size.
contract NFTRevenueDistributor is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Distribution {
        address collection;
        address paymentToken; // address(0) = native ETH
        address depositor; // refund destination on cancel/reclaim — never the platform admin's own wallet
        uint256 totalAmount; // actual amount received (see createDistribution's balance-delta note), not necessarily what was requested
        uint256 totalSupplyAtCreation; // collection.totalMinted() at creation time — the equal-split denominator
        uint256 claimedAmount;
        uint256 createdAt;
        uint256 expiresAt;
        bool reclaimed;
        string description;
    }

    uint256 public constant DISTRIBUTION_EXPIRATION = 365 days; // matches DividendDistributor's own expiry window
    uint16 public constant BPS_DENOMINATOR = 10000;
    uint16 public constant MAX_PLATFORM_FEE_BPS = 1000; // 10% cap enforced on-chain
    uint16 public platformFeeBps = 100; // 1% default, mirrors DividendDistributor.dividendFeeBps
    address public platformRecipient;

    Distribution[] public distributions; // index 0 unused, ids start at 1
    mapping(uint256 => mapping(uint256 => bool)) public hasClaimed; // distributionId => tokenId => claimed

    event DistributionCreated(uint256 indexed distributionId, address indexed collection, address indexed paymentToken, address depositor, uint256 amount, uint256 totalSupplyAtCreation, string description);
    event RewardClaimed(uint256 indexed distributionId, uint256 indexed tokenId, address indexed claimant, uint256 amount, uint256 fee);
    event UnclaimedReclaimed(uint256 indexed distributionId, uint256 amount);
    event DistributionCancelled(uint256 indexed distributionId, uint256 amountReturned);
    event PlatformRecipientUpdated(address indexed newRecipient);

    error DistributionNotFound();
    error AlreadyClaimed();
    error DistributionExpired();
    error DistributionNotExpired();
    error AlreadyReclaimed();
    error ZeroAmount();
    error ZeroAddress();
    error ZeroSupply();
    error TokenIdOutOfRange();
    error AmountTooSmall();
    error NotTokenOwner();
    error NotDepositor();
    error FeeTooHigh();
    error IncorrectPayment();
    error TransferFailed();

    constructor(address _admin, address _platformRecipient) Ownable(_admin) {
        if (_platformRecipient == address(0)) revert ZeroAddress();
        platformRecipient = _platformRecipient;
        distributions.push(); // burn index 0 so distributionId is 1-indexed, same convention as DividendDistributor
    }

    /// @notice Deposits `amount` of `paymentToken` (address(0) = native
    ///         ETH) as a reward round for `collection`'s holders — split
    ///         equally across every currently-minted tokenId. Requires
    ///         `collection` to expose `totalMinted()` (every LaunchNFT
    ///         clone does).
    function createDistribution(address collection, address paymentToken, uint256 amount, string calldata description)
        external
        payable
        nonReentrant
        returns (uint256 distributionId)
    {
        if (amount == 0) revert ZeroAmount();
        uint256 totalSupply = ILaunchNFT(collection).totalMinted();
        if (totalSupply == 0) revert ZeroSupply();

        // Balance-delta capture, not the requested `amount` verbatim — a
        // fee-on-transfer/deflationary paymentToken could otherwise deliver
        // less than requested, leaving this distribution's recorded
        // totalAmount overstated against what's actually held, exactly the
        // class of bug fixed in TokenLocker.lock() (see its own comment).
        uint256 actualAmount;
        if (paymentToken == address(0)) {
            if (msg.value != amount) revert IncorrectPayment();
            actualAmount = amount;
        } else {
            if (msg.value != 0) revert IncorrectPayment();
            uint256 before = IERC20(paymentToken).balanceOf(address(this));
            IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), amount);
            actualAmount = IERC20(paymentToken).balanceOf(address(this)) - before;
            if (actualAmount == 0) revert ZeroAmount();
        }

        // Reject a round too small to give even 1 wei per token — every
        // claim would burn that tokenId's slot for a zero payout, which
        // reads as "already claimed" forever afterward. Better to fail
        // loudly at deposit time than to silently void everyone's share.
        if (actualAmount < totalSupply) revert AmountTooSmall();

        distributionId = distributions.length;
        distributions.push(
            Distribution({
                collection: collection,
                paymentToken: paymentToken,
                depositor: msg.sender,
                totalAmount: actualAmount,
                totalSupplyAtCreation: totalSupply,
                claimedAmount: 0,
                createdAt: block.timestamp,
                expiresAt: block.timestamp + DISTRIBUTION_EXPIRATION,
                reclaimed: false,
                description: description
            })
        );
        emit DistributionCreated(distributionId, collection, paymentToken, msg.sender, actualAmount, totalSupply, description);
    }

    function claim(uint256 distributionId, uint256 tokenId) external nonReentrant {
        _claim(distributionId, tokenId, msg.sender);
    }

    /// @notice Silently skips (never reverts) any tokenId that's already
    ///         claimed, not owned by the caller, or otherwise invalid —
    ///         lets a holder of several tokenIds in the same collection
    ///         claim across all of them in one tx without one bad id
    ///         reverting the whole batch. Mirrors
    ///         DividendDistributor.batchClaimDividends' own shape.
    function batchClaim(uint256 distributionId, uint256[] calldata tokenIds) external nonReentrant {
        for (uint256 i = 0; i < tokenIds.length; i++) {
            try this.claimFor(distributionId, tokenIds[i], msg.sender) {} catch {}
        }
    }

    /// @dev External wrapper so batchClaim can call it via try/catch (only
    ///      external calls can be caught) while still running under the
    ///      batch call's own nonReentrant guard.
    function claimFor(uint256 distributionId, uint256 tokenId, address claimant) external {
        if (msg.sender != address(this)) revert();
        _claim(distributionId, tokenId, claimant);
    }

    function _claim(uint256 distributionId, uint256 tokenId, address claimant) internal {
        if (distributionId == 0 || distributionId >= distributions.length) revert DistributionNotFound();
        Distribution storage dist = distributions[distributionId];
        if (dist.reclaimed) revert AlreadyReclaimed();
        if (block.timestamp > dist.expiresAt) revert DistributionExpired();
        if (hasClaimed[distributionId][tokenId]) revert AlreadyClaimed();
        // CRITICAL: bound the claimable id set to exactly the supply this
        // distribution was split across. Without this, the number of
        // claimable shares is unbounded while the escrowed amount is not —
        // any tokenId minted AFTER creation (collections keep minting) would
        // pay out a full extra share, and because every distribution's funds
        // sit in this one contract balance, that surplus is drained straight
        // out of OTHER distributions' escrow. Total payout is now provably
        // capped at totalSupplyAtCreation * share <= totalAmount.
        if (tokenId >= dist.totalSupplyAtCreation) revert TokenIdOutOfRange();
        if (IERC721(dist.collection).ownerOf(tokenId) != claimant) revert NotTokenOwner();

        uint256 share = dist.totalAmount / dist.totalSupplyAtCreation;
        uint256 fee = (share * platformFeeBps) / BPS_DENOMINATOR;
        uint256 net = share - fee;

        // CEI — mark claimed and account for the payout before transferring.
        hasClaimed[distributionId][tokenId] = true;
        dist.claimedAmount += share;

        _pay(dist.paymentToken, platformRecipient, fee);
        _pay(dist.paymentToken, claimant, net);
        emit RewardClaimed(distributionId, tokenId, claimant, net, fee);
    }

    function _pay(address paymentToken, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (paymentToken == address(0)) {
            (bool ok, ) = payable(to).call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(paymentToken).safeTransfer(to, amount);
        }
    }

    /// @notice After expiry, the ORIGINAL DEPOSITOR (never anyone else)
    ///         pulls back whatever's left — genuinely-unclaimed shares plus
    ///         any per-share rounding dust from the integer division in
    ///         _claim, since dist.claimedAmount only ever accumulates the
    ///         amounts actually paid out.
    function reclaimUnclaimed(uint256 distributionId) external nonReentrant {
        if (distributionId == 0 || distributionId >= distributions.length) revert DistributionNotFound();
        Distribution storage dist = distributions[distributionId];
        if (dist.depositor != msg.sender) revert NotDepositor();
        if (dist.reclaimed) revert AlreadyReclaimed();
        if (block.timestamp <= dist.expiresAt) revert DistributionNotExpired();

        uint256 remaining = dist.totalAmount - dist.claimedAmount;
        dist.reclaimed = true;
        _pay(dist.paymentToken, dist.depositor, remaining);
        emit UnclaimedReclaimed(distributionId, remaining);
    }

    /// @notice Platform admin override for a mistaken/abusive distribution
    ///         (e.g. wrong collection address) — callable any time, not
    ///         just after expiry. Unlike DividendDistributor's own
    ///         cancelDistribution (which pays the remainder to whoever
    ///         calls it), this ALWAYS refunds the original depositor —
    ///         createDistribution here is permissionless, so paying an
    ///         admin-initiated cancel to the admin's own wallet instead
    ///         would let them redirect a stranger's deposited funds to
    ///         themselves.
    function cancelDistribution(uint256 distributionId) external onlyOwner nonReentrant {
        if (distributionId == 0 || distributionId >= distributions.length) revert DistributionNotFound();
        Distribution storage dist = distributions[distributionId];
        if (dist.reclaimed) revert AlreadyReclaimed();

        uint256 remaining = dist.totalAmount - dist.claimedAmount;
        dist.reclaimed = true;
        _pay(dist.paymentToken, dist.depositor, remaining);
        emit DistributionCancelled(distributionId, remaining);
    }

    // ---------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------

    function getDistributionCount() external view returns (uint256) {
        return distributions.length == 0 ? 0 : distributions.length - 1;
    }

    function getClaimableAmount(uint256 distributionId, uint256 tokenId) external view returns (uint256) {
        if (distributionId == 0 || distributionId >= distributions.length) return 0;
        Distribution storage dist = distributions[distributionId];
        if (dist.reclaimed || block.timestamp > dist.expiresAt || hasClaimed[distributionId][tokenId]) return 0;
        if (dist.totalSupplyAtCreation == 0 || tokenId >= dist.totalSupplyAtCreation) return 0;

        uint256 share = dist.totalAmount / dist.totalSupplyAtCreation;
        uint256 fee = (share * platformFeeBps) / BPS_DENOMINATOR;
        return share - fee;
    }

    // ---------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------

    function setPlatformFeeBps(uint16 bps) external onlyOwner {
        if (bps > MAX_PLATFORM_FEE_BPS) revert FeeTooHigh();
        platformFeeBps = bps;
    }

    function setPlatformRecipient(address r) external onlyOwner {
        if (r == address(0)) revert ZeroAddress();
        platformRecipient = r;
        emit PlatformRecipientUpdated(r);
    }
}
