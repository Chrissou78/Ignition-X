// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice V3 NonfungiblePositionManager shape: positions are NFTs; `collect` pays the owed fees of
///         two ERC-20s (set by the test) to the recipient, for the owner or an approved caller only.
contract MockV3PositionManager is ERC721 {
    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    struct Owed {
        IERC20 token0;
        IERC20 token1;
        uint256 amount0;
        uint256 amount1;
    }

    uint256 public nextId = 1;
    mapping(uint256 => Owed) public owed;

    constructor() ERC721("V3 Positions", "UNI-V3-POS") {}

    function mint(address to) external returns (uint256 id) {
        id = nextId++;
        _mint(to, id);
    }

    function setOwed(uint256 id, IERC20 t0, IERC20 t1, uint256 a0, uint256 a1) external {
        owed[id] = Owed(t0, t1, a0, a1);
    }

    function collect(CollectParams calldata p) external payable returns (uint256 a0, uint256 a1) {
        require(_isAuthorized(ownerOf(p.tokenId), msg.sender, p.tokenId), "not approved");
        Owed memory o = owed[p.tokenId];
        delete owed[p.tokenId];
        if (o.amount0 > 0) o.token0.transfer(p.recipient, o.amount0);
        if (o.amount1 > 0) o.token1.transfer(p.recipient, o.amount1);
        return (o.amount0, o.amount1);
    }
}
