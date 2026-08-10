// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice A deflationary/fee-on-transfer token for exercising TokenLocker's
///         defense against principal-accounting mismatches — every
///         transfer() and transferFrom() burns `feeBps` of the amount
///         instead of delivering it, so a caller who sends `amount` never
///         actually receives the full `amount`. See
///         TokenLocker.test.ts's "fee-on-transfer" describe block.
contract MockFeeOnTransferERC20 is ERC20 {
    uint16 public feeBps;

    constructor(string memory name_, string memory symbol_, uint16 _feeBps) ERC20(name_, symbol_) {
        feeBps = _feeBps;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) || to == address(0) || feeBps == 0) {
            super._update(from, to, value);
            return;
        }
        uint256 fee = (value * feeBps) / 10000;
        super._update(from, address(0xdead), fee); // burn the tax to a dead address, same net effect as a real deflationary token
        super._update(from, to, value - fee);
    }
}
