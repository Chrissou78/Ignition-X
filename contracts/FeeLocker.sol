// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {SafeERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {INonfungiblePositionManager} from "./interfaces/INonfungiblePositionManager.sol";

contract FeeLocker is ReentrancyGuard, Ownable2Step {
    using SafeERC20 for IERC20;

    struct Position {
        uint256 tokenId;
        address projectToken;
        address weth;
        address creatorOwner;
        address creatorRecipient;
        bool recipientRenounced;
        bool exists;
    }

    INonfungiblePositionManager public immutable positionManager;
    address public platformRecipient;

    mapping(uint256 => Position) public positions;

    event PositionLocked(uint256 indexed positionId, uint256 indexed nftTokenId, address indexed projectToken, address creator);
    event FeesCollected(uint256 indexed positionId, uint256 amountToCreator, uint256 amountToPlatform);
    event CreatorRecipientChanged(uint256 indexed positionId, address oldRecipient, address newRecipient);
    event CreatorOwnerChanged(uint256 indexed positionId, address oldOwner, address newOwner);
    event RecipientRenounced(uint256 indexed positionId);
    event PlatformRecipientChanged(address oldRecipient, address newRecipient);

    error NotPositionOwner();
    error RecipientIsRenounced();
    error PositionNotFound();
    error ZeroAddress();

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
            exists: true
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

        uint256 toCreator;
        uint256 toPlatform;

        if (token0 == pos.projectToken) {
            toCreator = amount0;
            toPlatform = amount1;
        } else {
            toCreator = amount1;
            toPlatform = amount0;
        }

        if (toCreator > 0) {
            IERC20(pos.projectToken).safeTransfer(pos.creatorRecipient, toCreator);
        }
        if (toPlatform > 0) {
            IERC20(pos.weth).safeTransfer(platformRecipient, toPlatform);
        }

        emit FeesCollected(positionId, toCreator, toPlatform);
    }

    modifier onlyCreatorOwner(uint256 positionId) {
        if (msg.sender != positions[positionId].creatorOwner) revert NotPositionOwner();
        _;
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

    function _positionToken0(uint256 nftTokenId) internal view returns (address token0) {
        (, , token0, , , , , , , , , ) = positionManager.positions(nftTokenId);
    }
}
