// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {INonfungiblePositionManager} from "./interfaces/INonfungiblePositionManager.sol";

interface IBurnable {
    function burn(uint256 amount) external;
}

contract FeeLocker is ReentrancyGuard, Ownable2Step {
    using SafeERC20 for IERC20;

    uint16 public constant BPS_DENOMINATOR = 10000;

    // Admin-configurable global split, applied to every position's fees on
    // every claim. Each pair must always sum to BPS_DENOMINATOR (enforced on
    // every write). Defaults: 50% / 50% on both sides.
    uint16 public tokenBurnBps = 5000;    // mandatory admin-set burn, off the top of the token fee
    uint16 public tokenCreatorBps = 5000; // remainder of the token fee, goes to creator (before creator's own optional burn below)
    uint16 public wethPlatformBps = 5000;
    uint16 public wethCreatorBps = 5000;

    struct Position {
        uint256 tokenId;
        address projectToken;
        address weth;
        address creatorOwner;
        address creatorRecipient;
        bool recipientRenounced;
        bool exists;
        // Creator-chosen extra burn, applied only to the creator's own token
        // share (post admin-split), never to the WETH share. 0-10000.
        uint16 creatorBurnBps;
        uint256 totalTokenBurned;   // combined: admin-mandated + creator-chosen
        uint256 burnCount;
        uint256 totalTokenClaimedToCreator;
        uint256 totalWethClaimedToCreator;
        uint256 totalWethClaimedToPlatform;
        uint256 claimCount;
    }

    INonfungiblePositionManager public immutable positionManager;
    address public platformRecipient;

    mapping(uint256 => Position) public positions;

    event PositionLocked(uint256 indexed positionId, uint256 indexed nftTokenId, address indexed projectToken, address creator);
    // Breakdown per claim, so indexers can distinguish admin-mandated burn
    // from the creator's own voluntary extra burn.
    event FeesDistributed(
        uint256 indexed positionId,
        uint256 tokenBurnedByAdminSplit,
        uint256 tokenBurnedByCreatorChoice,
        uint256 tokenToCreator,
        uint256 wethToCreator,
        uint256 wethToPlatform
    );
    event TokenDistributionUpdated(uint16 burnBps, uint16 creatorBps);
    event WethDistributionUpdated(uint16 platformBps, uint16 creatorBps);
    event CreatorBurnBpsChanged(uint256 indexed positionId, uint16 oldBps, uint16 newBps);
    event CreatorRecipientChanged(uint256 indexed positionId, address oldRecipient, address newRecipient);
    event CreatorOwnerChanged(uint256 indexed positionId, address oldOwner, address newOwner);
    event RecipientRenounced(uint256 indexed positionId);
    event PlatformRecipientChanged(address oldRecipient, address newRecipient);

    error NotPositionOwner();
    error RecipientIsRenounced();
    error PositionNotFound();
    error ZeroAddress();
    error InvalidBps();

    constructor(address _positionManager, address _platformRecipient, address _admin) Ownable(_admin) {
        positionManager = INonfungiblePositionManager(_positionManager);
        platformRecipient = _platformRecipient;
    }

    function registerPosition(
        uint256 positionId,
        uint256 nftTokenId,
        address projectToken,
        address weth,
        address creator
    ) external onlyOwner {
        if (creator == address(0)) revert ZeroAddress();
        positions[positionId] = Position({
            tokenId: nftTokenId,
            projectToken: projectToken,
            weth: weth,
            creatorOwner: creator,
            creatorRecipient: creator,
            recipientRenounced: false,
            exists: true,
            creatorBurnBps: 0,
            totalTokenBurned: 0,
            burnCount: 0,
            totalTokenClaimedToCreator: 0,
            totalWethClaimedToCreator: 0,
            totalWethClaimedToPlatform: 0,
            claimCount: 0
        });
        emit PositionLocked(positionId, nftTokenId, projectToken, creator);
    }

    // Permissionless on purpose: anyone can trigger a claim/distribution for
    // any position, so fees never get stuck waiting on the platform backend
    // or a single privileged caller to be online.
    function collectAndDistribute(uint256 positionId) external nonReentrant {
        Position storage pos = positions[positionId];
        if (!pos.exists) revert PositionNotFound();

        (uint256 amount0, uint256 amount1) = positionManager.collect(
            INonfungiblePositionManager.CollectParams({
                tokenId: pos.tokenId,
                recipient: address(this),
                amount0Max: type(uint128).max,
                amount1Max: type(uint128).max
            })
        );

        address token0 = _positionToken0(pos.tokenId);

        uint256 grossToken;
        uint256 grossWeth;

        if (token0 == pos.projectToken) {
            grossToken = amount0;
            grossWeth = amount1;
        } else {
            grossToken = amount1;
            grossWeth = amount0;
        }

        // --- Token side: two-stage split ---
        // Stage 1 (admin-mandated): grossToken -> adminBurn + creatorGross.
        // creatorGross computed directly from bps, adminBurn takes the
        // remainder — avoids leaving rounding dust unaccounted for.
        uint256 creatorGross = 0;
        uint256 adminBurn = 0;
        if (grossToken > 0) {
            creatorGross = (grossToken * tokenCreatorBps) / BPS_DENOMINATOR;
            adminBurn = grossToken - creatorGross;
        }

        // Stage 2 (creator's own choice): of creatorGross, the creator may
        // elect to burn a portion instead of receiving it. Same
        // remainder-catches-dust approach.
        uint256 creatorOwnBurn = 0;
        uint256 netTokenToCreator = creatorGross;
        if (creatorGross > 0 && pos.creatorBurnBps > 0) {
            netTokenToCreator = (creatorGross * (BPS_DENOMINATOR - pos.creatorBurnBps)) / BPS_DENOMINATOR;
            creatorOwnBurn = creatorGross - netTokenToCreator;
        }

        uint256 totalTokenBurn = adminBurn + creatorOwnBurn;

        // --- WETH side: admin split only, no burn (burning WETH is meaningless) ---
        uint256 wethToCreator = 0;
        uint256 wethToPlatform = 0;
        if (grossWeth > 0) {
            wethToCreator = (grossWeth * wethCreatorBps) / BPS_DENOMINATOR;
            wethToPlatform = grossWeth - wethToCreator;
        }

        if (totalTokenBurn > 0) {
            // Single combined burn call — same token, no need to call burn()
            // twice for the admin-mandated and creator-chosen portions.
            IBurnable(pos.projectToken).burn(totalTokenBurn);
            pos.totalTokenBurned += totalTokenBurn;
            pos.burnCount += 1;
        }
        if (netTokenToCreator > 0) {
            IERC20(pos.projectToken).safeTransfer(pos.creatorRecipient, netTokenToCreator);
        }
        if (wethToCreator > 0) {
            IERC20(pos.weth).safeTransfer(pos.creatorRecipient, wethToCreator);
        }
        if (wethToPlatform > 0) {
            IERC20(pos.weth).safeTransfer(platformRecipient, wethToPlatform);
        }

        pos.totalTokenClaimedToCreator += netTokenToCreator;
        pos.totalWethClaimedToCreator += wethToCreator;
        pos.totalWethClaimedToPlatform += wethToPlatform;
        pos.claimCount += 1;

        emit FeesDistributed(positionId, adminBurn, creatorOwnBurn, netTokenToCreator, wethToCreator, wethToPlatform);
    }

    modifier onlyCreatorOwner(uint256 positionId) {
        if (msg.sender != positions[positionId].creatorOwner) revert NotPositionOwner();
        _;
    }

    // --- Admin: global distribution split, applies to all positions ---

    function setTokenDistribution(uint16 burnBps, uint16 creatorBps) external onlyOwner {
        if (burnBps + creatorBps != BPS_DENOMINATOR) revert InvalidBps();
        tokenBurnBps = burnBps;
        tokenCreatorBps = creatorBps;
        emit TokenDistributionUpdated(burnBps, creatorBps);
    }

    function setWethDistribution(uint16 platformBps, uint16 creatorBps) external onlyOwner {
        if (platformBps + creatorBps != BPS_DENOMINATOR) revert InvalidBps();
        wethPlatformBps = platformBps;
        wethCreatorBps = creatorBps;
        emit WethDistributionUpdated(platformBps, creatorBps);
    }

    // --- Creator: optional extra burn of their own token share, per position ---

    function setCreatorBurnBps(uint256 positionId, uint16 bps) external onlyCreatorOwner(positionId) {
        if (bps > BPS_DENOMINATOR) revert InvalidBps();
        Position storage pos = positions[positionId];
        uint16 old = pos.creatorBurnBps;
        pos.creatorBurnBps = bps;
        emit CreatorBurnBpsChanged(positionId, old, bps);
    }

    // --- Creator: who receives the creator's share, per position ---

    function setCreatorRecipient(uint256 positionId, address newRecipient) external onlyCreatorOwner(positionId) {
        Position storage pos = positions[positionId];
        if (pos.recipientRenounced) revert RecipientIsRenounced();
        if (newRecipient == address(0)) revert ZeroAddress();
        address old = pos.creatorRecipient;
        pos.creatorRecipient = newRecipient;
        emit CreatorRecipientChanged(positionId, old, newRecipient);
    }

    function transferCreatorOwnership(uint256 positionId, address newOwner) external onlyCreatorOwner(positionId) {
        if (newOwner == address(0)) revert ZeroAddress();
        address old = positions[positionId].creatorOwner;
        positions[positionId].creatorOwner = newOwner;
        emit CreatorOwnerChanged(positionId, old, newOwner);
    }

    function renounceRecipientControl(uint256 positionId) external onlyCreatorOwner(positionId) {
        positions[positionId].recipientRenounced = true;
        emit RecipientRenounced(positionId);
    }

    function setPlatformRecipient(address newRecipient) external onlyOwner {
        if (newRecipient == address(0)) revert ZeroAddress();
        address old = platformRecipient;
        platformRecipient = newRecipient;
        emit PlatformRecipientChanged(old, newRecipient);
    }

    function getPositionStats(uint256 positionId)
        external
        view
        returns (
            uint16 creatorBurnBps,
            uint256 totalTokenBurned,
            uint256 burnCount,
            uint256 totalTokenClaimedToCreator,
            uint256 totalWethClaimedToCreator,
            uint256 totalWethClaimedToPlatform,
            uint256 claimCount
        )
    {
        Position storage pos = positions[positionId];
        return (
            pos.creatorBurnBps,
            pos.totalTokenBurned,
            pos.burnCount,
            pos.totalTokenClaimedToCreator,
            pos.totalWethClaimedToCreator,
            pos.totalWethClaimedToPlatform,
            pos.claimCount
        );
    }

    function _positionToken0(uint256 nftTokenId) internal view returns (address token0) {
        (, , token0, , , , , , , , , ) = positionManager.positions(nftTokenId);
    }
}
