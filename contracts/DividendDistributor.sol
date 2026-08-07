// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {RevenueShareToken} from "./RevenueShareToken.sol";

/// @title DividendDistributor
/// @notice Ported near-as-is from Qwilon's core/DividendDistributor.sol
///         (D:\Frontend\RWA-Experts) — confirmed via a dedicated research
///         pass to already be exactly the "artist deposits earnings,
///         holders claim their pro-rata share" engine this plan needs, no
///         adaptation to its core mechanics required. One instance per
///         campaign's RevenueShareToken. Payment token is USDG for this
///         platform (passed per-distribution, same as Qwilon's version —
///         not hardcoded, in case a future distribution ever needs a
///         different token).
contract DividendDistributor is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant DISTRIBUTOR_ROLE = keccak256("DISTRIBUTOR_ROLE");

    RevenueShareToken public immutable token;
    uint256 public constant DIVIDEND_EXPIRATION = 365 days;
    uint16 public constant BPS_DENOMINATOR = 10000;
    uint16 public dividendFeeBps = 100; // 1% default, same as Qwilon's DIVIDEND_FEE_BPS
    address public feeRecipient;

    struct Distribution {
        uint256 snapshotId;
        uint256 snapshotBlock;
        address paymentToken;
        uint256 totalAmount;
        uint256 claimedAmount;
        uint256 createdAt;
        uint256 expiresAt;
        bool reclaimed;
        string description;
    }

    Distribution[] public distributions; // index 0 unused, ids start at 1 (matches Qwilon's 1-indexed distributionId)
    mapping(uint256 => mapping(address => bool)) public hasClaimed;

    event DistributionCreated(uint256 indexed distributionId, address indexed paymentToken, uint256 amount, uint256 snapshotId, string description);
    event DividendClaimed(uint256 indexed distributionId, address indexed investor, uint256 amount, uint256 fee);
    event UnclaimedReclaimed(uint256 indexed distributionId, uint256 amount);
    event DistributionCancelled(uint256 indexed distributionId, uint256 amountReturned);

    error SnapshotTooRecent();
    error DistributionNotFound();
    error AlreadyClaimed();
    error DistributionExpired();
    error DistributionNotExpired();
    error AlreadyReclaimed();
    error ZeroAmount();
    error ZeroAddress();
    error NoBalanceAtSnapshot();

    constructor(address _token, address _admin, address _feeRecipient) {
        if (_token == address(0) || _admin == address(0) || _feeRecipient == address(0)) revert ZeroAddress();
        token = RevenueShareToken(_token);
        feeRecipient = _feeRecipient;
        _grantRole(DEFAULT_ADMIN_ROLE, _admin);
        _grantRole(DISTRIBUTOR_ROLE, _admin);
        distributions.push(); // burn index 0 so distributionId is 1-indexed
    }

    /// @notice Reuses an already-taken snapshot — reverts if that
    ///         snapshot's block hasn't been finalized yet.
    function createDistribution(address paymentToken, uint256 amount, string calldata description)
        external
        onlyRole(DISTRIBUTOR_ROLE)
        nonReentrant
        returns (uint256 distributionId)
    {
        if (amount == 0) revert ZeroAmount();
        uint256 snapshotId = token.getCurrentSnapshotId();
        uint256 snapBlock = token.snapshotBlock(snapshotId);
        if (snapBlock >= block.number) revert SnapshotTooRecent();

        IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), amount);
        distributionId = _recordDistribution(snapshotId, snapBlock, paymentToken, amount, description);
    }

    /// @notice Snapshots AND funds in one call — the convenient path for
    ///         an artist self-serving a payout.
    function createDistributionWithSnapshot(address paymentToken, uint256 amount, string calldata description)
        external
        onlyRole(DISTRIBUTOR_ROLE)
        nonReentrant
        returns (uint256 distributionId, uint256 snapshotId)
    {
        if (amount == 0) revert ZeroAmount();
        // token.snapshot() is SNAPSHOT_ROLE-gated on RevenueShareToken —
        // this distributor must be granted that role at deploy time
        // (see MusicCampaignFactory) for this path to work.
        snapshotId = token.snapshot();
        uint256 snapBlock = token.snapshotBlock(snapshotId);

        IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), amount);
        distributionId = _recordDistribution(snapshotId, snapBlock, paymentToken, amount, description);
    }

    function _recordDistribution(uint256 snapshotId, uint256 snapBlock, address paymentToken, uint256 amount, string calldata description)
        internal
        returns (uint256 distributionId)
    {
        distributionId = distributions.length;
        distributions.push(
            Distribution({
                snapshotId: snapshotId,
                snapshotBlock: snapBlock,
                paymentToken: paymentToken,
                totalAmount: amount,
                claimedAmount: 0,
                createdAt: block.timestamp,
                expiresAt: block.timestamp + DIVIDEND_EXPIRATION,
                reclaimed: false,
                description: description
            })
        );
        emit DistributionCreated(distributionId, paymentToken, amount, snapshotId, description);
    }

    function claimDividend(uint256 distributionId) external nonReentrant {
        _claim(distributionId, msg.sender);
    }

    /// @notice Silently skips (never reverts) any id that's invalid,
    ///         expired, already claimed, or zero-balance-at-snapshot —
    ///         lets a holder claim across many rounds in one tx without
    ///         one bad id reverting the whole batch.
    function batchClaimDividends(uint256[] calldata distributionIds) external nonReentrant {
        for (uint256 i = 0; i < distributionIds.length; i++) {
            try this.claimDividendFor(distributionIds[i], msg.sender) {} catch {}
        }
    }

    /// @dev External wrapper so batchClaimDividends can call it via
    ///      `try/catch` (only external calls can be caught) while still
    ///      running under the batch call's own nonReentrant guard.
    function claimDividendFor(uint256 distributionId, address investor) external {
        if (msg.sender != address(this)) revert(); // only callable via batchClaimDividends' try/catch
        _claim(distributionId, investor);
    }

    function _claim(uint256 distributionId, address investor) internal {
        if (distributionId == 0 || distributionId >= distributions.length) revert DistributionNotFound();
        Distribution storage dist = distributions[distributionId];
        if (dist.reclaimed) revert AlreadyReclaimed();
        if (block.timestamp > dist.expiresAt) revert DistributionExpired();
        if (hasClaimed[distributionId][investor]) revert AlreadyClaimed();

        uint256 balance = token.balanceOfAt(investor, dist.snapshotId);
        if (balance == 0) revert NoBalanceAtSnapshot();
        uint256 totalSupplyAtSnapshot = token.totalSupplyAt(dist.snapshotId);

        uint256 dividend = (dist.totalAmount * balance) / totalSupplyAtSnapshot;
        uint256 fee = (dividend * dividendFeeBps) / BPS_DENOMINATOR;
        if (dividendFeeBps > 0 && fee == 0) fee = 1; // matches Qwilon's MIN_FEE floor
        uint256 netDividend = dividend - fee;

        // CEI — mark claimed before transferring.
        hasClaimed[distributionId][investor] = true;
        dist.claimedAmount += dividend;

        IERC20(dist.paymentToken).safeTransfer(feeRecipient, fee);
        IERC20(dist.paymentToken).safeTransfer(investor, netDividend);
        emit DividendClaimed(distributionId, investor, netDividend, fee);
    }

    function reclaimUnclaimed(uint256 distributionId) external onlyRole(DISTRIBUTOR_ROLE) nonReentrant {
        if (distributionId == 0 || distributionId >= distributions.length) revert DistributionNotFound();
        Distribution storage dist = distributions[distributionId];
        if (dist.reclaimed) revert AlreadyReclaimed();
        if (block.timestamp <= dist.expiresAt) revert DistributionNotExpired();

        uint256 remaining = dist.totalAmount - dist.claimedAmount;
        dist.reclaimed = true;
        if (remaining > 0) IERC20(dist.paymentToken).safeTransfer(msg.sender, remaining);
        emit UnclaimedReclaimed(distributionId, remaining);
    }

    function cancelDistribution(uint256 distributionId) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (distributionId == 0 || distributionId >= distributions.length) revert DistributionNotFound();
        Distribution storage dist = distributions[distributionId];
        if (dist.reclaimed) revert AlreadyReclaimed();

        uint256 remaining = dist.totalAmount - dist.claimedAmount;
        dist.reclaimed = true;
        if (remaining > 0) IERC20(dist.paymentToken).safeTransfer(msg.sender, remaining);
        emit DistributionCancelled(distributionId, remaining);
    }

    // --- View helpers for the dashboard ---

    function getDistributionCount() external view returns (uint256) {
        return distributions.length == 0 ? 0 : distributions.length - 1;
    }

    function getClaimableAmount(uint256 distributionId, address investor) external view returns (uint256) {
        if (distributionId == 0 || distributionId >= distributions.length) return 0;
        Distribution storage dist = distributions[distributionId];
        if (dist.reclaimed || block.timestamp > dist.expiresAt || hasClaimed[distributionId][investor]) return 0;

        uint256 balance = token.balanceOfAt(investor, dist.snapshotId);
        if (balance == 0) return 0;
        uint256 totalSupplyAtSnapshot = token.totalSupplyAt(dist.snapshotId);
        if (totalSupplyAtSnapshot == 0) return 0;

        uint256 dividend = (dist.totalAmount * balance) / totalSupplyAtSnapshot;
        uint256 fee = (dividend * dividendFeeBps) / BPS_DENOMINATOR;
        if (dividendFeeBps > 0 && fee == 0) fee = 1;
        return dividend - fee;
    }

    function setDividendFeeBps(uint16 bps) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(bps <= 1000, "fee too high"); // 10% cap
        dividendFeeBps = bps;
    }

    function setFeeRecipient(address recipient) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (recipient == address(0)) revert ZeroAddress();
        feeRecipient = recipient;
    }
}
