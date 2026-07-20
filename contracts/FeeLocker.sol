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

interface IStakingPoolReward {
    function notifyReward(uint256 wethAmount, uint256 tokenAmount) external;
}

/// @title FeeLocker
/// @notice Holds every launched project's Uniswap V3 LP position and, on each
///         permissionless collect, splits the harvested fees between the
///         platform and the project's StakingPool. Creators receive nothing —
///         all discretionary creator controls have been removed.
contract FeeLocker is ReentrancyGuard, Ownable2Step {
    using SafeERC20 for IERC20;

    uint16 public constant BPS_DENOMINATOR = 10000;
    uint16 public constant MAX_PLATFORM_BPS = 5000;

    // WETH side: platform vs staking pool
    uint16 public wethPlatformBps = 5000;
    uint16 public wethStakingBps = 5000;

    // Token side: burned vs staking pool
    uint16 public tokenBurnBps = 5000;
    uint16 public tokenStakingBps = 5000;

    struct Position {
        uint256 tokenId;
        address projectToken;
        address weth;
        address stakingPool;
        bool exists;
        uint256 totalTokenBurned;
        uint256 burnCount;
        uint256 totalTokenClaimedToStaking;
        uint256 totalWethClaimedToStaking;
        uint256 totalWethClaimedToPlatform;
        uint256 claimCount;
    }

    INonfungiblePositionManager public immutable positionManager;
    address public platformRecipient;

    mapping(uint256 => Position) public positions;

    event PositionLocked(uint256 indexed positionId, uint256 indexed nftTokenId, address indexed projectToken, address stakingPool);
    event FeesDistributed(
        uint256 indexed positionId,
        uint256 tokenBurned,
        uint256 tokenToStaking,
        uint256 wethToStaking,
        uint256 wethToPlatform
    );
    event TokenDistributionUpdated(uint16 burnBps, uint16 stakingBps);
    event WethDistributionUpdated(uint16 platformBps, uint16 stakingBps);
    event StakingPoolChanged(uint256 indexed positionId, address oldPool, address newPool);
    event PlatformRecipientChanged(address oldRecipient, address newRecipient);

    error PositionNotFound();
    error ZeroAddress();
    error InvalidBps();
    error PlatformShareTooHigh();

    constructor(address _positionManager, address _platformRecipient, address _admin) Ownable(_admin) {
        positionManager = INonfungiblePositionManager(_positionManager);
        platformRecipient = _platformRecipient;
    }

    function registerPosition(
        uint256 positionId,
        uint256 nftTokenId,
        address projectToken,
        address weth,
        address stakingPool
    ) external onlyOwner {
        if (stakingPool == address(0)) revert ZeroAddress();
        positions[positionId] = Position({
            tokenId: nftTokenId,
            projectToken: projectToken,
            weth: weth,
            stakingPool: stakingPool,
            exists: true,
            totalTokenBurned: 0,
            burnCount: 0,
            totalTokenClaimedToStaking: 0,
            totalWethClaimedToStaking: 0,
            totalWethClaimedToPlatform: 0,
            claimCount: 0
        });
        emit PositionLocked(positionId, nftTokenId, projectToken, stakingPool);
    }

    /// @notice Repoints a position at a new pool (e.g. pool migration). Not routine.
    function setStakingPool(uint256 positionId, address newPool) external onlyOwner {
        Position storage pos = positions[positionId];
        if (!pos.exists) revert PositionNotFound();
        if (newPool == address(0)) revert ZeroAddress();
        address old = pos.stakingPool;
        pos.stakingPool = newPool;
        emit StakingPoolChanged(positionId, old, newPool);
    }

    /// @notice Permissionless: anyone (including a StakingPool's own auto-harvest
    /// hook, or a keeper bot) can trigger collection/distribution for any position.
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

        uint256 tokenToStaking = 0;
        uint256 tokenBurned = 0;
        if (grossToken > 0) {
            tokenToStaking = (grossToken * tokenStakingBps) / BPS_DENOMINATOR;
            tokenBurned = grossToken - tokenToStaking;
        }

        uint256 wethToStaking = 0;
        uint256 wethToPlatform = 0;
        if (grossWeth > 0) {
            wethToStaking = (grossWeth * wethStakingBps) / BPS_DENOMINATOR;
            wethToPlatform = grossWeth - wethToStaking;
        }

        if (tokenBurned > 0) {
            IBurnable(pos.projectToken).burn(tokenBurned);
            pos.totalTokenBurned += tokenBurned;
            pos.burnCount += 1;
        }

        if (tokenToStaking > 0 || wethToStaking > 0) {
            if (tokenToStaking > 0) IERC20(pos.projectToken).forceApprove(pos.stakingPool, tokenToStaking);
            if (wethToStaking > 0) IERC20(pos.weth).forceApprove(pos.stakingPool, wethToStaking);
            IStakingPoolReward(pos.stakingPool).notifyReward(wethToStaking, tokenToStaking);
        }

        if (wethToPlatform > 0) {
            IERC20(pos.weth).safeTransfer(platformRecipient, wethToPlatform);
        }

        pos.totalTokenClaimedToStaking += tokenToStaking;
        pos.totalWethClaimedToStaking += wethToStaking;
        pos.totalWethClaimedToPlatform += wethToPlatform;
        pos.claimCount += 1;

        emit FeesDistributed(positionId, tokenBurned, tokenToStaking, wethToStaking, wethToPlatform);
    }

    function setTokenDistribution(uint16 burnBps, uint16 stakingBps) external onlyOwner {
        if (burnBps + stakingBps != BPS_DENOMINATOR) revert InvalidBps();
        tokenBurnBps = burnBps;
        tokenStakingBps = stakingBps;
        emit TokenDistributionUpdated(burnBps, stakingBps);
    }

    function setWethDistribution(uint16 platformBps, uint16 stakingBps) external onlyOwner {
        if (platformBps + stakingBps != BPS_DENOMINATOR) revert InvalidBps();
        if (platformBps > MAX_PLATFORM_BPS) revert PlatformShareTooHigh();
        wethPlatformBps = platformBps;
        wethStakingBps = stakingBps;
        emit WethDistributionUpdated(platformBps, stakingBps);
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
            uint256 totalTokenBurned,
            uint256 burnCount,
            uint256 totalTokenClaimedToStaking,
            uint256 totalWethClaimedToStaking,
            uint256 totalWethClaimedToPlatform,
            uint256 claimCount
        )
    {
        Position storage pos = positions[positionId];
        return (
            pos.totalTokenBurned,
            pos.burnCount,
            pos.totalTokenClaimedToStaking,
            pos.totalWethClaimedToStaking,
            pos.totalWethClaimedToPlatform,
            pos.claimCount
        );
    }

    function _positionToken0(uint256 nftTokenId) internal view returns (address token0) {
        (, , token0, , , , , , , , , ) = positionManager.positions(nftTokenId);
    }
}
