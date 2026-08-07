// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {KYCVerifier} from "./KYCVerifier.sol";
import {RevenueShareToken} from "./RevenueShareToken.sol";
import {MusicRevenueSale} from "./MusicRevenueSale.sol";
import {DividendDistributor} from "./DividendDistributor.sol";
import {RevenueShareTokenFactory} from "./RevenueShareTokenFactory.sol";
import {MusicRevenueSaleFactory} from "./MusicRevenueSaleFactory.sol";
import {DividendDistributorFactory} from "./DividendDistributorFactory.sol";

/// @title MusicCampaignFactory
/// @notice Deploys the three contracts a music revenue-share campaign needs
///         (RevenueShareToken + MusicRevenueSale + DividendDistributor),
///         all pointed at the platform's one shared KYCVerifier singleton —
///         replaces Qwilon's RWALaunchpadFactory, which hardwires an
///         escrow+NFT+compliance-module bundle this narrower vertical
///         doesn't need (no RWAProjectNFT equivalent here at all — a
///         campaign's identity/name-uniqueness lives on this factory
///         directly, same pattern as LaunchFactory.tickerTaken).
/// @dev Delegates the actual `new X(...)` calls to three thin per-contract
///      deployer contracts (RevenueShareTokenFactory/MusicRevenueSaleFactory/
///      DividendDistributorFactory) rather than deploying them inline —
///      embedding all three contracts' creation bytecode directly in this
///      contract pushed it over the 24576-byte EIP-170 deploy-size limit
///      (RevenueShareToken alone is far heavier than LaunchToken, given the
///      AccessControl + Checkpoints + KYC logic it carries). Same fix
///      LaunchFactory already applies via StakingPoolFactory for StakingPool.
/// @dev The on-chain enforcement point for the binding artist agreement:
///      createCampaign only deploys anything after verifying the artist's
///      EIP-712 signature recovers to msg.sender over the EXACT
///      ArtistCommitment struct the frontend generated the agreement PDF
///      for (frontend/app/api/music-rwa/agreement/{generate,sign}) — no
///      valid signature over that document's hash, no campaign.
contract MusicCampaignFactory is Ownable2Step, ReentrancyGuard {
    using ECDSA for bytes32;

    bytes32 private constant ARTIST_COMMITMENT_TYPEHASH =
        keccak256("ArtistCommitment(address artist,string name,uint16 revenueShareBps,bytes32 documentHash,uint256 timestamp)");

    bytes32 private immutable _domainSeparator;

    KYCVerifier public immutable kycVerifier;
    address public immutable usdg;
    address public platformFeeRecipient;

    RevenueShareTokenFactory public immutable tokenFactory;
    MusicRevenueSaleFactory public immutable saleFactory;
    DividendDistributorFactory public immutable distributorFactory;

    uint16 public platformSaleFeeBps = 250; // 2.5% of raised USDG on a successful sale
    uint16 public constant MAX_REVENUE_SHARE_BPS = 10000; // 100% — the artist could in principle commit their entire share
    uint256 public minFundingGoal = 100 ether; // USDG, 18 decimals assumed — adjust if the real USDG token differs
    uint256 public minDurationDays = 7;
    uint256 public maxDurationDays = 180;

    // keccak(name) — global campaign-name uniqueness, mirrors
    // LaunchFactory.tickerTaken. This alone is ALSO the commitment's replay
    // guard: the signed ArtistCommitment struct is bound to `name`, so
    // replaying a signature necessarily means resubmitting the same name —
    // which nameTaken already rejects. A separate "commitment used" map
    // would only ever be checked after nameTaken already reverted for the
    // exact same call, so it was dead code and got removed rather than kept
    // around unreachable.
    mapping(bytes32 => bool) public nameTaken;

    struct CampaignInfo {
        address token;
        address sale;
        address distributor;
        address artist;
        string name;
        uint16 revenueShareBps;
        bytes32 agreementDocHash;
    }
    CampaignInfo[] public campaigns;

    event CampaignCreated(
        address indexed campaign,
        address indexed artist,
        address token,
        address sale,
        address distributor,
        string name,
        uint16 revenueShareBps,
        bytes32 agreementDocHash
    );

    error InvalidSignature();
    error NameTaken();
    error InvalidRevenueShare();
    error InvalidFundingGoal();
    error InvalidDuration();
    error ZeroAddress();
    error ZeroSupply();

    constructor(
        address _kycVerifier,
        address _usdg,
        address _admin,
        address _platformFeeRecipient,
        address _tokenFactory,
        address _saleFactory,
        address _distributorFactory
    ) Ownable(_admin) {
        if (
            _kycVerifier == address(0) || _usdg == address(0) || _platformFeeRecipient == address(0) ||
            _tokenFactory == address(0) || _saleFactory == address(0) || _distributorFactory == address(0)
        ) revert ZeroAddress();
        kycVerifier = KYCVerifier(payable(_kycVerifier)); // see RevenueShareToken.sol's identical cast for why payable() is needed
        usdg = _usdg;
        platformFeeRecipient = _platformFeeRecipient;
        tokenFactory = RevenueShareTokenFactory(_tokenFactory);
        saleFactory = MusicRevenueSaleFactory(_saleFactory);
        distributorFactory = DividendDistributorFactory(_distributorFactory);

        // Must match frontend/components/rwa/AgreementSignPanel.tsx's
        // signTypedDataAsync domain byte-for-byte.
        _domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("HoodXchange Music RWA")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    function createCampaign(
        string calldata name,
        string calldata symbol,
        uint256 totalSupply,
        uint256 fundingGoal,
        uint256 durationDays,
        uint16 revenueShareBps,
        bytes32 agreementDocHash,
        uint256 commitmentTimestamp,
        bytes calldata agreementSignature
    ) external nonReentrant returns (address token, address sale, address distributor) {
        if (totalSupply == 0) revert ZeroSupply();
        if (revenueShareBps == 0 || revenueShareBps > MAX_REVENUE_SHARE_BPS) revert InvalidRevenueShare();
        if (fundingGoal < minFundingGoal) revert InvalidFundingGoal();
        if (durationDays < minDurationDays || durationDays > maxDurationDays) revert InvalidDuration();

        bytes32 nameKey = keccak256(bytes(name));
        if (nameTaken[nameKey]) revert NameTaken();

        // --- Verify the binding artist commitment on-chain ---
        bytes32 structHash = keccak256(
            abi.encode(ARTIST_COMMITMENT_TYPEHASH, msg.sender, keccak256(bytes(name)), revenueShareBps, agreementDocHash, commitmentTimestamp)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator, structHash));
        if (digest.recover(agreementSignature) != msg.sender) revert InvalidSignature();

        nameTaken[nameKey] = true;

        // --- Deploy the campaign's three contracts (via the thin sub-
        // factories — see the contract-level @dev note for why) ---
        // RevenueShareToken's constructor needs the sale contract's address
        // as MINTER_ROLE holder, but the sale contract's constructor needs
        // the token's address — deploy the token first with a placeholder
        // minter (this factory), grant MINTER_ROLE to the sale contract
        // once it exists, then revoke the factory's own temporary hold.
        token = tokenFactory.deploy(name, symbol, address(kycVerifier), address(this), address(this));

        sale = saleFactory.deploy(
            address(kycVerifier),
            usdg,
            token,
            msg.sender, // artist
            totalSupply,
            fundingGoal,
            block.timestamp + durationDays * 1 days,
            platformSaleFeeBps,
            platformFeeRecipient,
            owner()
        );

        // Same bootstrapping-then-transfer pattern as RevenueShareToken
        // above — passing address(this) as admin here (not owner()
        // directly) so this function can grant the artist DISTRIBUTOR_ROLE
        // below; without it, the factory would never hold DEFAULT_ADMIN_ROLE
        // on this contract and that grantRole call would simply revert.
        distributor = distributorFactory.deploy(token, address(this), platformFeeRecipient);

        // RevenueShareToken's constructor granted address(this) (this
        // factory) DEFAULT_ADMIN_ROLE/AGENT_ROLE/SNAPSHOT_ROLE/
        // RECOVERY_ROLE as a bootstrapping convenience so this function
        // can wire MINTER_ROLE/SNAPSHOT_ROLE below — every one of those
        // roles gets moved to the real platform owner (or the sale/
        // distributor contracts, where the role actually belongs) before
        // this function returns. The factory itself must end up holding
        // NONE of them; otherwise it would retain permanent freeze/forced-
        // transfer/recovery power over every campaign it ever deploys.
        RevenueShareToken tokenContract = RevenueShareToken(token);
        tokenContract.grantRole(tokenContract.MINTER_ROLE(), sale);
        tokenContract.revokeRole(tokenContract.MINTER_ROLE(), address(this));
        // Distributor needs SNAPSHOT_ROLE to self-serve
        // createDistributionWithSnapshot(); artist gets DISTRIBUTOR_ROLE on
        // the distributor itself (granted below) so they can trigger payouts
        // without needing the platform admin each time.
        tokenContract.grantRole(tokenContract.SNAPSHOT_ROLE(), distributor);
        tokenContract.revokeRole(tokenContract.SNAPSHOT_ROLE(), address(this));
        tokenContract.grantRole(tokenContract.AGENT_ROLE(), owner());
        tokenContract.revokeRole(tokenContract.AGENT_ROLE(), address(this));
        tokenContract.grantRole(tokenContract.RECOVERY_ROLE(), owner());
        tokenContract.revokeRole(tokenContract.RECOVERY_ROLE(), address(this));
        tokenContract.grantRole(tokenContract.DEFAULT_ADMIN_ROLE(), owner());
        tokenContract.revokeRole(tokenContract.DEFAULT_ADMIN_ROLE(), address(this));

        DividendDistributor distributorContract = DividendDistributor(distributor);
        bytes32 distributorRole = distributorContract.DISTRIBUTOR_ROLE();
        bytes32 distributorAdminRole = distributorContract.DEFAULT_ADMIN_ROLE();
        // Artist gets DISTRIBUTOR_ROLE directly so they can self-serve
        // payouts; owner() gets both roles as the platform's own admin
        // backstop; the factory ends up holding neither, same "no
        // permanent factory-held power over a deployed campaign" rule as
        // the token above.
        distributorContract.grantRole(distributorRole, msg.sender);
        distributorContract.grantRole(distributorRole, owner());
        distributorContract.grantRole(distributorAdminRole, owner());
        distributorContract.revokeRole(distributorRole, address(this));
        distributorContract.revokeRole(distributorAdminRole, address(this));

        campaigns.push(CampaignInfo(token, sale, distributor, msg.sender, name, revenueShareBps, agreementDocHash));

        emit CampaignCreated(token, msg.sender, token, sale, distributor, name, revenueShareBps, agreementDocHash);
    }

    function getCampaignCount() external view returns (uint256) {
        return campaigns.length;
    }

    // --- Admin ---

    function setPlatformSaleFeeBps(uint16 bps) external onlyOwner {
        require(bps <= 1000, "fee too high"); // 10% cap
        platformSaleFeeBps = bps;
    }

    function setPlatformFeeRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        platformFeeRecipient = recipient;
    }

    function setFundingGoalBounds(uint256 newMin) external onlyOwner {
        minFundingGoal = newMin;
    }

    function setDurationBounds(uint256 newMinDays, uint256 newMaxDays) external onlyOwner {
        require(newMinDays > 0 && newMinDays <= newMaxDays, "invalid bounds");
        minDurationDays = newMinDays;
        maxDurationDays = newMaxDays;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparator;
    }
}
