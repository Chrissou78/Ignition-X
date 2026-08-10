// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

/// @notice Mock NonfungiblePositionManager. Supports:
///         - mint()/positions()/collect(): used by LaunchFactory and
///           general position lifecycle.
///         - setPosition()/setCollectable(): test-only setters used by
///           FeeLocker.test.ts to seed a position's token ordering and its
///           next collectible fee amounts without going through a real mint.
///         - ownerOf()/safeTransferFrom(): minimal ERC-721 ownership +
///           transfer, just enough for TokenLocker.test.ts to pull a
///           position in/out via the same calls the real
///           NonfungiblePositionManager exposes.
contract MockPositionManager {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }

    struct Position {
        address token0;
        address token1;
        uint24 fee;
        uint128 liquidity;
        address owner;
        uint256 tokensOwed0;
        uint256 tokensOwed1;
    }

    uint256 public nextTokenId = 1;
    mapping(uint256 => Position) public positionsById;

    // --- Test-only setters -------------------------------------------------

    function setPosition(uint256 tokenId, address token0, address token1) external {
        positionsById[tokenId].token0 = token0;
        positionsById[tokenId].token1 = token1;
    }

    function setCollectable(uint256 tokenId, uint256 amount0, uint256 amount1) external {
        positionsById[tokenId].tokensOwed0 = amount0;
        positionsById[tokenId].tokensOwed1 = amount1;
    }

    // --- Real-path functions -------------------------------------------------

    function mint(MintParams calldata params)
        external
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        require(block.timestamp <= params.deadline, "expired");

        amount0 = params.amount0Desired;
        amount1 = params.amount1Desired;
        require(amount0 >= params.amount0Min && amount1 >= params.amount1Min, "slippage");

        if (amount0 > 0) IERC20(params.token0).transferFrom(msg.sender, address(this), amount0);
        if (amount1 > 0) IERC20(params.token1).transferFrom(msg.sender, address(this), amount1);

        tokenId = nextTokenId++;
        liquidity = uint128(amount0 + amount1);

        positionsById[tokenId] = Position({
            token0: params.token0,
            token1: params.token1,
            fee: params.fee,
            liquidity: liquidity,
            owner: params.recipient,
            tokensOwed0: 0,
            tokensOwed1: 0
        });
    }

    mapping(uint256 => address) public getApproved;

    function ownerOf(uint256 tokenId) external view returns (address) {
        return positionsById[tokenId].owner;
    }

    function approve(address to, uint256 tokenId) external {
        require(positionsById[tokenId].owner == msg.sender, "not owner");
        getApproved[tokenId] = to;
    }

    function safeTransferFrom(address from, address to, uint256 tokenId) external {
        Position storage p = positionsById[tokenId];
        require(p.owner == from, "not owner");
        require(msg.sender == from || msg.sender == getApproved[tokenId], "not authorized");
        getApproved[tokenId] = address(0);
        p.owner = to;
        if (to.code.length > 0) {
            IERC721Receiver(to).onERC721Received(msg.sender, from, tokenId, "");
        }
    }

    function positions(uint256 tokenId)
        external
        view
        returns (
            uint96 nonce,
            address operator,
            address token0,
            address token1,
            uint24 fee,
            int24 tickLower,
            int24 tickUpper,
            uint128 liquidity,
            uint256 feeGrowthInside0LastX128,
            uint256 feeGrowthInside1LastX128,
            uint128 tokensOwed0,
            uint128 tokensOwed1
        )
    {
        Position storage p = positionsById[tokenId];
        return (0, address(0), p.token0, p.token1, p.fee, 0, 0, p.liquidity, 0, 0, uint128(p.tokensOwed0), uint128(p.tokensOwed1));
    }

    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function collect(CollectParams calldata params) external returns (uint256 amount0, uint256 amount1) {
        Position storage p = positionsById[params.tokenId];
        amount0 = p.tokensOwed0 < params.amount0Max ? p.tokensOwed0 : params.amount0Max;
        amount1 = p.tokensOwed1 < params.amount1Max ? p.tokensOwed1 : params.amount1Max;
        p.tokensOwed0 -= amount0;
        p.tokensOwed1 -= amount1;
        if (amount0 > 0) IERC20(p.token0).transfer(params.recipient, amount0);
        if (amount1 > 0) IERC20(p.token1).transfer(params.recipient, amount1);
    }
}
