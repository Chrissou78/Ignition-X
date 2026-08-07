// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {KYCVerifier} from "./KYCVerifier.sol";
import {RevenueShareToken} from "./RevenueShareToken.sol";

/// @title MusicRevenueSale
/// @notice One per campaign, deployed by MusicCampaignFactory — a single
///         straight sale of revenue-share tokens for USDG, no milestones.
///         Replaces Qwilon's core/RWAEscrowVault.sol (D:\Frontend\
///         RWA-Experts), which is overbuilt for this use case: this keeps
///         the KYC-gated invest()/pro-rata token math/platform-fee-split
///         it got right, and drops the milestone-release bookkeeping,
///         FUNDED->COMPLETED two-step close, and dispute/snapshot-refund
///         machinery entirely — funds go straight to the artist on
///         success, no admin-gated trickle.
contract MusicRevenueSale is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State {
        Active,
        Funded,
        Failed
    }

    KYCVerifier public immutable kycVerifier;
    IERC20 public immutable usdg;
    RevenueShareToken public immutable token;
    address public immutable artist;

    uint256 public immutable totalSupplyForSale;
    uint256 public immutable fundingGoal; // USDG, same decimals as the USDG token itself
    uint256 public immutable deadline;
    uint16 public immutable platformFeeBps; // taken from raised USDG on success

    address public platformFeeRecipient;

    State public state = State.Active;
    uint256 public totalRaised;
    mapping(address => uint256) public contributions; // USDG contributed, used for both allocation math and refunds
    mapping(address => bool) public hasClaimedTokens;
    bool public artistWithdrawn;

    uint8 public constant LEVEL_INVESTOR = 1;

    event Invested(address indexed investor, uint256 amountUsdg, uint256 tokenAllocation);
    event SaleClosed(State result, uint256 totalRaised);
    event TokensClaimed(address indexed investor, uint256 amount);
    event RefundClaimed(address indexed investor, uint256 amount);
    event ArtistProceedsWithdrawn(uint256 amount);

    error SaleNotActive();
    error SaleStillActive();
    error AlreadyClosed();
    error NotFunded();
    error NotFailed();
    error AlreadyClaimed();
    error NothingToClaim();
    error ZeroAmount();
    error ZeroAddress();
    error KYCRequired();
    error TransferFailed();

    constructor(
        address _kycVerifier,
        address _usdg,
        address _token,
        address _artist,
        uint256 _totalSupplyForSale,
        uint256 _fundingGoal,
        uint256 _deadline,
        uint16 _platformFeeBps,
        address _platformFeeRecipient,
        address _admin
    ) Ownable(_admin) {
        if (_kycVerifier == address(0) || _usdg == address(0) || _token == address(0) || _artist == address(0) || _platformFeeRecipient == address(0)) {
            revert ZeroAddress();
        }
        kycVerifier = KYCVerifier(payable(_kycVerifier)); // see RevenueShareToken.sol's identical cast for why payable() is needed
        usdg = IERC20(_usdg);
        token = RevenueShareToken(_token);
        artist = _artist;
        totalSupplyForSale = _totalSupplyForSale;
        fundingGoal = _fundingGoal;
        deadline = _deadline;
        platformFeeBps = _platformFeeBps;
        platformFeeRecipient = _platformFeeRecipient;
    }

    /// @notice KYC-gated — pulls USDG, records the contribution. Token
    ///         allocation is computed and minted at claimTokens() time
    ///         (once the sale's final totalRaised is known), not per-
    ///         investment, so early and late investors get the same
    ///         raised-USDG-proportional share regardless of contribution
    ///         order.
    function invest(uint256 amountUsdg, uint8 level, uint16 countryCode, uint256 expiry, bytes calldata signature) external nonReentrant {
        if (state != State.Active) revert SaleNotActive();
        if (block.timestamp > deadline) revert SaleNotActive();
        if (amountUsdg == 0) revert ZeroAmount();
        if (level < LEVEL_INVESTOR) revert KYCRequired();
        if (!kycVerifier.verify(msg.sender, level, countryCode, expiry, signature)) revert KYCRequired();

        usdg.safeTransferFrom(msg.sender, address(this), amountUsdg);
        contributions[msg.sender] += amountUsdg;
        totalRaised += amountUsdg;

        // Allocation is informational at this point (final split only
        // exact once the sale closes and totalRaised stops changing) —
        // emitted for indexer/dashboard visibility.
        uint256 allocation = (amountUsdg * totalSupplyForSale) / fundingGoal;
        emit Invested(msg.sender, amountUsdg, allocation);

        if (totalRaised >= fundingGoal) {
            _close(State.Funded);
        }
    }

    /// @notice Callable by anyone once the deadline passes, closing the
    ///         sale as Funded (goal met) or Failed (goal not met) —
    ///         permissionless so a stalled sale that already hit its goal
    ///         doesn't need the artist/admin to show up.
    function closeSale() external nonReentrant {
        if (state != State.Active) revert AlreadyClosed();
        if (block.timestamp <= deadline && totalRaised < fundingGoal) revert SaleStillActive();
        _close(totalRaised >= fundingGoal ? State.Funded : State.Failed);
    }

    function _close(State result) internal {
        state = result;
        emit SaleClosed(result, totalRaised);
    }

    /// @notice Investor pulls their pro-rata allocation once Funded — one
    ///         mint call, computed against the FINAL totalRaised (never
    ///         changes again once Funded), 100% of totalSupplyForSale
    ///         minted in aggregate across every claim (rounding dust aside).
    function claimTokens() external nonReentrant {
        if (state != State.Funded) revert NotFunded();
        if (hasClaimedTokens[msg.sender]) revert AlreadyClaimed();
        uint256 contributed = contributions[msg.sender];
        if (contributed == 0) revert NothingToClaim();

        hasClaimedTokens[msg.sender] = true;
        uint256 allocation = (contributed * totalSupplyForSale) / totalRaised;
        token.mint(msg.sender, allocation);
        emit TokensClaimed(msg.sender, allocation);
    }

    /// @notice Investor pulls back their USDG if the sale failed to reach
    ///         its goal by the deadline.
    function claimRefund() external nonReentrant {
        if (state != State.Failed) revert NotFailed();
        uint256 contributed = contributions[msg.sender];
        if (contributed == 0) revert NothingToClaim();

        contributions[msg.sender] = 0;
        usdg.safeTransfer(msg.sender, contributed);
        emit RefundClaimed(msg.sender, contributed);
    }

    /// @notice Artist pulls 100% - platformFeeBps of raised USDG once
    ///         Funded — straight to the artist, no milestone release
    ///         schedule (the deliberate simplification vs. Qwilon's
    ///         releaseMilestoneFunds).
    function withdrawArtistProceeds() external nonReentrant {
        if (state != State.Funded) revert NotFunded();
        if (artistWithdrawn) revert AlreadyClaimed();
        artistWithdrawn = true;

        uint256 platformCut = (totalRaised * platformFeeBps) / 10000;
        uint256 artistProceeds = totalRaised - platformCut;

        if (platformCut > 0) usdg.safeTransfer(platformFeeRecipient, platformCut);
        usdg.safeTransfer(artist, artistProceeds);
        emit ArtistProceedsWithdrawn(artistProceeds);
    }

    function setPlatformFeeRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        platformFeeRecipient = recipient;
    }
}
