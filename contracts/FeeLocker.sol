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

    struct Position {
        uint256 tokenId;
        address projectToken;
        address weth;
        address creatorOwner;
        address creatorRecipient;
        bool recipientRenounced;
        bool exists;
        // --- Creator-configured auto-burn on claim ---
        uint16 creatorBurnBps; // 0-10000; % of the creator's token-fee share to burn on each claim
        // --- Lifetime statistics ---
        uint256 totalBurned;
        uint256 burnCount;
        uint256 totalClaimedToCreator; // net amount actually paid out to creator (post-burn)
        uint256 totalClaimedToPlatform;
        uint256 claimCount;
    }

    INonfungiblePositionManager public immutable positionManager;
    address public platformRecipient;

    mapping(uint256 => Position) public positions;

    event PositionLocked(uint256 indexed positionId, uint256 indexed nftTokenId, address indexed projectToken, address creator);
    event FeesCollected(uint256 indexed positionId, uint256 amountToCreator, uint256 amountToPlatform, uint256 amountBurned);
    event TokensBurned(uint256 indexed positionId, uint256 amount, uint256 totalBurned, uint256 burnCount);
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
            totalBurned: 0,
            burnCount: 0,
            totalClaimedToCreator: 0,
            totalClaimedToPlatform: 0,
            claimCount: 0
        });
        emit PositionLocked(positionId, nftTokenId, projectToken, creator);
    }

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

        uint256 grossToCreator;
        uint256 toPlatform;

        if (token0 == pos.projectToken) {
            grossToCreator = amount0;
            toPlatform = amount1;
        } else {
            grossToCreator = amount1;
            toPlatform = amount0;
        }

        // --- Creator-configured auto-burn, applied to the creator's
        // token-fee share before it ever leaves the contract. ---
        uint256 burnAmount = 0;
        if (pos.creatorBurnBps > 0 && grossToCreator > 0) {
            burnAmount = (grossToCreator * pos.creatorBurnBps) / BPS_DENOMINATOR;
        }
        uint256 netToCreator = grossToCreator - burnAmount;

        if (burnAmount > 0) {
            IBurnable(pos.projectToken).burn(burnAmount);
            pos.totalBurned += burnAmount;
            pos.burnCount += 1;
            emit TokensBurned(positionId, burnAmount, pos.totalBurned, pos.burnCount);
        }

        if (netToCreator > 0) {
            IERC20(pos.projectToken).safeTransfer(pos.creatorRecipient, netToCreator);
        }
        if (toPlatform > 0) {
            IERC20(pos.weth).safeTransfer(platformRecipient, toPlatform);
        }

        pos.totalClaimedToCreator += netToCreator;
        pos.totalClaimedToPlatform += toPlatform;
        pos.claimCount += 1;

        emit FeesCollected(positionId, netToCreator, toPlatform, burnAmount);
    }

    modifier onlyCreatorOwner(uint256 positionId) {
        if (msg.sender != positions[positionId].creatorOwner) revert NotPositionOwner();
        _;
    }

    /// @notice Creator sets what % (in basis points, 0-10000) of their own
    /// token-fee share should be auto-burned on every future claim.
    /// This is the "token settings" burn allocation — distinct from the
    /// spontaneous, holder-initiated burns available in the swap UI.
    function setCreatorBurnBps(uint256 positionId, uint16 bps) external onlyCreatorOwner(positionId) {
        if (bps > BPS_DENOMINATOR) revert InvalidBps();
        Position storage pos = positions[positionId];
        uint16 old = pos.creatorBurnBps;
        pos.creatorBurnBps = bps;
        emit CreatorBurnBpsChanged(positionId, old, bps);
    }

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

    /// @notice Convenience read for the frontend: everything needed to
    /// render the fee/burn settings panel and its statistics in one call.
    function getPositionStats(uint256 positionId)
        external
        view
        returns (
            uint16 creatorBurnBps,
            uint256 totalBurned,
            uint256 burnCount,
            uint256 totalClaimedToCreator,
            uint256 totalClaimedToPlatform,
            uint256 claimCount
        )
    {
        Position storage pos = positions[positionId];
        return (
            pos.creatorBurnBps,
            pos.totalBurned,
            pos.burnCount,
            pos.totalClaimedToCreator,
            pos.totalClaimedToPlatform,
            pos.claimCount
        );
    }

    function _positionToken0(uint256 nftTokenId) internal view returns (address token0) {
        (, , token0, , , , , , , , , ) = positionManager.positions(nftTokenId);
    }
}
